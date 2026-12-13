<template>
  <div ref="containerRef" class="viewer-container">
    <div 
      v-if="hoveredPart" 
      class="model-tooltip"
      :style="{ 
        left: tooltipPos.x + 'px', 
        top: tooltipPos.y + 'px' 
      }"
    >
      <div class="tooltip-name">{{ hoveredPart.name }}</div>
      <div v-if="hoveredPart.description" class="tooltip-desc">
        {{ hoveredPart.description }}
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, onMounted, onBeforeUnmount, watch, reactive } from "vue";
import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import type { ModelPart, PartNode, TexturePack } from "../types/models";
import { clampAnimationTime, isPlayableClip } from "../animation/playback";
import { getTextureLookupNames } from "../textures/keys";
import { PartEdges } from "../rendering/partEdges";

interface Props {
  modelPath: string;
  selectedPart: ModelPart | null;
  selectedTexturePack: TexturePack | null;
  /** id скрытых узлов иерархии (Object3D.uuid). */
  hiddenNodeIds: Set<string>;
  focusOnSelectedPart?: boolean;
  showPartEdges?: boolean;
  isAnimationPlaying?: boolean;
  animationTime?: number;
  animationSpeed?: number;
  animationLoop?: boolean;
  lightPosition?: { x: number; y: number; z: number };
  showLightHelper?: boolean;
}

const props = defineProps<Props>();

const emit = defineEmits<{
  partsLoaded: [parts: ModelPart[], tree: PartNode[]];
  partClick: [part: ModelPart];
  animationsLoaded: [hasAnimations: boolean, duration: number];
  animationTimeUpdate: [time: number];
  animationFinished: [];
}>();

const containerRef = ref<HTMLDivElement>();
let scene: THREE.Scene;
let camera: THREE.PerspectiveCamera;
let renderer: THREE.WebGLRenderer;
let controls: OrbitControls;
let model: THREE.Group;
let raycaster: THREE.Raycaster;
let mouse: THREE.Vector2;
let animationId: number;
let directionalLight: THREE.DirectionalLight;
let lightHelperGroup: THREE.Group;
let lightSprite: THREE.Sprite;
let lightLine: THREE.Line;
let partEdges: PartEdges | undefined;
let edgePoseVersion = 0;
let disposed = false;

const hoveredPart = ref<ModelPart | null>(null);
const tooltipPos = reactive({ x: 0, y: 0 });

// Переменные для анимации
let mixer: THREE.AnimationMixer | null = null;
let currentAction: THREE.AnimationAction | null = null;
let currentDuration = 0;
let clock: THREE.Clock;

const parts: ModelPart[] = [];
// Так как модель принудительно центрируется в сцене (см. loadModel),
// базовый pivot для вращения по умолчанию - мировой (0,0,0).
const defaultOrbitTarget = new THREE.Vector3(0, 0, 0);

onMounted(() => {
  clock = new THREE.Clock();
  initScene();
  loadModel();
  animate();
  window.addEventListener("resize", onWindowResize);
  containerRef.value?.addEventListener("click", onCanvasClick);
  containerRef.value?.addEventListener("mousemove", onMouseMove);
});

onBeforeUnmount(() => {
  disposed = true;
  partEdges?.dispose();
  window.removeEventListener("resize", onWindowResize);
  containerRef.value?.removeEventListener("click", onCanvasClick);
  containerRef.value?.removeEventListener("mousemove", onMouseMove);
  
  cancelAnimationFrame(animationId);
  if (mixer) {
    mixer.stopAllAction();
    mixer.removeEventListener("finished", onAnimationFinished);
  }
  renderer.dispose();
  controls.dispose();
});

// Обработка движения мыши для тултипа
function onMouseMove(event: MouseEvent) {
  if (!containerRef.value || !model) return;

  const rect = containerRef.value.getBoundingClientRect();
  
  // Обновляем координаты для Raycaster (нормализованные -1..1)
  mouse.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
  mouse.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;

  // Обновляем позицию тултипа в пикселях (с небольшим отступом от курсора)
  tooltipPos.x = event.clientX - rect.left + 15;
  tooltipPos.y = event.clientY - rect.top + 15;

  raycaster.setFromCamera(mouse, camera);
  // Скрытые узлы raycaster не пропускает сам — отфильтровываем вручную.
  const intersects = raycaster
    .intersectObjects(model.children, true)
    .filter((hit) => isEffectivelyVisible(hit.object));

  if (intersects.length > 0 && intersects[0]) {
    const clickedMesh = intersects[0].object as THREE.Mesh;
    const part = parts.find((p) => p.mesh === clickedMesh);

    if (part) {
      hoveredPart.value = part;
      containerRef.value.style.cursor = 'pointer';
    } else {
      hoveredPart.value = null;
      containerRef.value.style.cursor = 'default';
    }
  } else {
    hoveredPart.value = null;
    containerRef.value.style.cursor = 'default';
  }
}

watch(
  () => props.selectedPart,
  (newPart) => {
    highlightPart(newPart);
    updateOrbitTarget(newPart);
  },
);

watch(
  () => props.showPartEdges,
  (visible) => void partEdges?.setEnabled(visible === true),
);

watch(
  () => props.focusOnSelectedPart,
  () => {
    updateOrbitTarget(props.selectedPart);
  },
);

watch(
  () => props.selectedTexturePack,
  (newPack) => {
    if (newPack) {
      applyTexturePack(newPack);
    }
  },
);

watch(
  () => props.hiddenNodeIds,
  (hiddenNodeIds) => {
    updatePartsVisibility(hiddenNodeIds);
  },
  { deep: true },
);

// Пауза не перематывает: с нуля начинается только повтор после конца.
watch(
  () => props.isAnimationPlaying,
  (isPlaying) => {
    if (!currentAction || !mixer) return;
    if (isPlaying && currentAction.time >= currentDuration - 1e-5) {
      currentAction.reset().play();
      mixer.update(0);
      edgePoseVersion++;
      emit("animationTimeUpdate", 0);
    }
    currentAction.paused = !isPlaying;
  },
);

// Сюда приходят только явные перемотки. Привязывать проп к текущему
// времени нельзя: тогда каждый кадр откатывал бы микшер назад.
watch(
  () => props.animationTime,
  (time) => {
    if (!mixer || !currentAction || time === undefined) return;
    const position = clampAnimationTime(time, currentDuration);
    currentAction.time = position;
    mixer.update(0); // Поза применяется и на паузе.
    edgePoseVersion++;
    emit("animationTimeUpdate", position);
  },
  { flush: "sync" },
);

watch(
  () => props.animationSpeed,
  (speed) => {
    if (currentAction && speed !== undefined && Number.isFinite(speed) && speed > 0) {
      currentAction.timeScale = speed;
    }
  },
);

watch(
  () => props.animationLoop,
  (loop) => {
    if (currentAction) configureLoop(currentAction, loop !== false);
  },
);

function configureLoop(action: THREE.AnimationAction, loop: boolean) {
  action.setLoop(loop ? THREE.LoopRepeat : THREE.LoopOnce, loop ? Infinity : 1);
  action.clampWhenFinished = !loop;
}

function onAnimationFinished() {
  emit("animationTimeUpdate", currentDuration);
  emit("animationFinished");
}

// Позиция источника света
watch(
  () => props.lightPosition,
  (pos) => {
    if (!pos) return;
    if (directionalLight) {
      directionalLight.position.set(pos.x, pos.y, pos.z);
    }
    if (lightSprite) {
      lightSprite.position.set(pos.x, pos.y, pos.z);
    }
    if (lightLine) {
      const positions = lightLine.geometry.attributes.position as THREE.BufferAttribute;
      positions.setXYZ(0, pos.x, pos.y, pos.z);
      positions.needsUpdate = true;
      lightLine.computeLineDistances();
    }
  },
  { deep: true },
);

// Видимость хелпера источника света
watch(
  () => props.showLightHelper,
  (visible) => {
    if (lightHelperGroup) {
      lightHelperGroup.visible = visible ?? true;
    }
  },
);

function createSunTexture(): THREE.CanvasTexture {
  const size = 128;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d")!;
  const cx = size / 2, cy = size / 2;

  // Лучи
  ctx.save();
  ctx.strokeStyle = "rgba(255, 210, 60, 0.85)";
  ctx.lineWidth = 2.5;
  ctx.lineCap = "round";
  for (let i = 0; i < 8; i++) {
    const angle = (i / 8) * Math.PI * 2;
    ctx.beginPath();
    ctx.moveTo(cx + Math.cos(angle) * 24, cy + Math.sin(angle) * 24);
    ctx.lineTo(cx + Math.cos(angle) * 36, cy + Math.sin(angle) * 36);
    ctx.stroke();
  }
  ctx.restore();

  // Внешнее свечение
  const glow = ctx.createRadialGradient(cx, cy, 8, cx, cy, 22);
  glow.addColorStop(0, "rgba(255, 240, 100, 1)");
  glow.addColorStop(0.5, "rgba(255, 180, 30, 0.9)");
  glow.addColorStop(1, "rgba(255, 100, 0, 0)");
  ctx.fillStyle = glow;
  ctx.beginPath();
  ctx.arc(cx, cy, 22, 0, Math.PI * 2);
  ctx.fill();

  // Яркий центр
  const core = ctx.createRadialGradient(cx - 2, cy - 2, 0, cx, cy, 9);
  core.addColorStop(0, "rgba(255, 255, 255, 1)");
  core.addColorStop(0.6, "rgba(255, 240, 120, 1)");
  core.addColorStop(1, "rgba(255, 200, 50, 0.9)");
  ctx.fillStyle = core;
  ctx.beginPath();
  ctx.arc(cx, cy, 9, 0, Math.PI * 2);
  ctx.fill();

  return new THREE.CanvasTexture(canvas);
}

function initScene() {
  if (!containerRef.value) return;

  // Scene
  scene = new THREE.Scene();
  scene.background = new THREE.Color(0xf0f0f0);

  // Camera
  camera = new THREE.PerspectiveCamera(
    60,
    containerRef.value.clientWidth / containerRef.value.clientHeight,
    0.1,
    1000,
  );
  camera.position.set(5, 3, 5);

  // Renderer
  renderer = new THREE.WebGLRenderer({ antialias: true });
  renderer.setSize(
    containerRef.value.clientWidth,
    containerRef.value.clientHeight,
  );
  renderer.setPixelRatio(window.devicePixelRatio);
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap; // Для красивых мягких краев тени
  containerRef.value.appendChild(renderer.domElement);

  // Controls
  controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;
  controls.dampingFactor = 0.05;

  // Lights
  const ambientLight = new THREE.AmbientLight(0xffffff, 0.6);
  scene.add(ambientLight);

  directionalLight = new THREE.DirectionalLight(0xffffff, 0.8);
  directionalLight.position.set(5, 10, 7);

  directionalLight.castShadow = true;

  directionalLight.shadow.mapSize.width = 2048;
  directionalLight.shadow.mapSize.height = 2048;

  const d = 10;
  directionalLight.shadow.camera.left = -d;
  directionalLight.shadow.camera.right = d;
  directionalLight.shadow.camera.top = d;
  directionalLight.shadow.camera.bottom = -d;
  directionalLight.shadow.camera.near = 0.5;
  directionalLight.shadow.camera.far = 50;

  scene.add(directionalLight);

  // Хелпер источника света (спрайт + линия к центру)
  lightHelperGroup = new THREE.Group();

  const spriteTexture = createSunTexture();
  const spriteMat = new THREE.SpriteMaterial({
    map: spriteTexture,
    depthTest: false,
    transparent: true,
  });
  lightSprite = new THREE.Sprite(spriteMat);
  lightSprite.scale.set(2, 2, 1);
  lightSprite.position.set(5, 10, 7);
  lightHelperGroup.add(lightSprite);

  const lineGeo = new THREE.BufferGeometry();
  const linePositions = new Float32Array([5, 10, 7, 0, 0, 0]);
  lineGeo.setAttribute("position", new THREE.BufferAttribute(linePositions, 3));
  const lineMat = new THREE.LineDashedMaterial({
    color: 0xf5a623,
    dashSize: 0.4,
    gapSize: 0.25,
    opacity: 0.6,
    transparent: true,
  });
  lightLine = new THREE.Line(lineGeo, lineMat);
  lightLine.computeLineDistances();
  lightHelperGroup.add(lightLine);

  lightHelperGroup.visible = props.showLightHelper ?? true;
  scene.add(lightHelperGroup);

  const planeGeometry = new THREE.PlaneGeometry(200, 200);
  const planeMaterial = new THREE.ShadowMaterial({ opacity: 0.5 });
  const plane = new THREE.Mesh(planeGeometry, planeMaterial);

  plane.rotation.x = -Math.PI / 2;
  plane.position.y = 0;
  plane.receiveShadow = true;

  scene.add(plane);

  // Raycaster for picking
  raycaster = new THREE.Raycaster();
  mouse = new THREE.Vector2();
}

function applyEmbeddedVertexColors(mesh: THREE.Mesh) {
  if (!mesh.geometry.attributes.color) return;

  const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
  materials.forEach((material) => {
    if (material instanceof THREE.MeshStandardMaterial) {
      material.vertexColors = true;
      material.needsUpdate = true;
    }
  });
}

function applyMetro2020FallbackColors(mesh: THREE.Mesh) {
  const colors: Record<string, number> = {
    "Bel-Plast": 0xd8dadb,
    "bel": 0xdfe1e2,
    "White": 0xe8e9ea,
    "Plast1": 0xd7d9da,
    "plastic": 0xd8d9da,
    "Gray": 0x77797a,
    "Gray-Xpom": 0x77797a,
    "Gray.001": 0x77797a,
    "A1": 0xd8dadb,
    "Bak1": 0x8f9496,
    "Bak2": 0x8f9496,
    "Telega": 0x5f6263,
    "Prujini": 0x555858,
    "AKB": 0x404244,
    "BRU": 0x404244,
    "Inverter": 0x5f6263,
    "INV-Kond": 0x5f6263,
    "Compressor": 0x77797a,
    "Osushitel": 0x77797a,
    "PSN": 0x77797a,
    "Kreslo": 0x4a5663,
    "POL": 0x77797a,
    "KondKab": 0x9a9da0,
    "Kond-Salon": 0xd7d9da,
    "3Grani": 0xbfc2c3,
    "StekloObogredBox": 0x18334a,
    "BLUE": 0x003cb3,
    "Red": 0xc62828,
    "Rezina": 0x171717,
    "Rezina1": 0x171717,
    "Black": 0x111111,
    "BLACK": 0x111111,
    "Dark": 0x111111,
    "Glass": 0x18334a,
    "BLACK-Glass": 0x18334a,
    "Xpom": 0x18334a,
  };

  const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
  materials.forEach((material) => {
    if (!(material instanceof THREE.MeshStandardMaterial)) return;
    const fallback = colors[material.name];
    if (fallback === undefined) return;
    material.color.setHex(fallback);
    material.needsUpdate = true;
  });
}

function fixIvolgaMaterialTransparency(mesh: THREE.Mesh) {
  const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
  materials.forEach((material) => {
    if (material.name === "Стекло" || material.name === "Орнамент") return;

    material.transparent = false;
    material.depthWrite = true;
    material.opacity = 1;
    material.needsUpdate = true;
  });
}

function fixIvolgaBlackBodyBand(mesh: THREE.Mesh) {
  if (mesh.name !== "sub_shape_547001") return;

  const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
  materials.forEach((material) => {
    if (!(material instanceof THREE.MeshStandardMaterial)) return;
    material.map = null;
    material.color.setHex(0x92999d);
    material.transparent = false;
    material.depthWrite = true;
    material.needsUpdate = true;
  });
}

function getSourceTextureName(
  material: THREE.Material | THREE.Material[] | undefined,
): string | undefined {
  const first = Array.isArray(material) ? material[0] : material;
  if (!(first instanceof THREE.MeshStandardMaterial)) return undefined;
  // GLTFLoader пишет сюда URI картинки для внешних glTF-текстур; у GLB
  // со встроенными картинками имя пустое — тогда работает фолбэк на материал.
  return first.map?.name || undefined;
}

function loadModel() {
  const loader = new GLTFLoader();

  // Преобразовать относительный путь в абсолютный для работы внутри iframe
  let absolutePath: string;

  if (props.modelPath.startsWith("http")) {
    // Уже абсолютный URL
    absolutePath = props.modelPath;
  } else {
    // Относительный путь - резолвим относительно самого курса (document.baseURI),
    // чтобы пути работали и в iframe LMS, и при открытии страницы напрямую.
    const baseUrl = document.baseURI;
    absolutePath = new URL(props.modelPath, baseUrl).href;
  }

  console.log("Загрузка модели:", absolutePath);

  loader.load(
    absolutePath,
    (gltf) => {
      if (disposed) return;
      model = gltf.scene;

      // Извлечь все детали модели
      model.traverse((child) => {
        if (child instanceof THREE.Mesh) {
          child.castShadow = true;
          child.receiveShadow = true;
          applyEmbeddedVertexColors(child);
          if (props.modelPath.includes("81-775/81-775.glb")) {
            applyMetro2020FallbackColors(child);
          }
          if (props.modelPath.includes("models/ivolga3/")) {
            fixIvolgaMaterialTransparency(child);
            fixIvolgaBlackBodyBand(child);
          }
          const part: ModelPart = {
            id: child.uuid,
            name: child.name || "Unnamed",
            materialName: child.material?.name || "default",
            textureSource: getSourceTextureName(child.material),
            mesh: child,
            // Извлечь описание из userData если есть
            description: child.userData?.description,
            metadata: child.userData,
          };
          parts.push(part);

          // Добавить свойство для хранения оригинального материала
          (child as any).baseMaterial = child.material.clone();
          (child as any).originalMaterial = child.material.clone();

          // Инициализировать видимость
          part.visible = true;
        }
      });

      scene.add(model);
      if (props.selectedTexturePack) {
        applyTexturePack(props.selectedTexturePack);
      }

      // Центрировать модель
      const box = new THREE.Box3().setFromObject(model);
      const center = box.getCenter(new THREE.Vector3());
      model.position.x -= center.x;
      model.position.z -= center.z;
      model.position.y -= box.min.y;

      // В glTF бывают «анимации» из одной статичной позы (например,
      // у 81-775 и TEM23). Воспроизводить там нечего.
      const playableClips = gltf.animations.filter(isPlayableClip);
      if (playableClips.length > 0) {
        currentDuration = playableClips[0]!.duration;
        mixer = new THREE.AnimationMixer(model);
        currentAction = mixer.clipAction(playableClips[0]!);
        currentAction.timeScale = props.animationSpeed ?? 1;
        configureLoop(currentAction, props.animationLoop !== false);
        currentAction.play();
        currentAction.paused = !props.isAnimationPlaying;
        mixer.addEventListener("finished", onAnimationFinished);
        emit("animationsLoaded", true, currentDuration);
        console.log("Воспроизводимых анимаций:", playableClips.length, "Длительность:", currentDuration);
      } else {
        emit("animationsLoaded", false, 0);
        if (gltf.animations.length > 0) {
          console.info("Модель содержит только статичные ключевые кадры — воспроизведение недоступно");
        }
      }

      partEdges = new PartEdges(scene, model);
      void partEdges.setEnabled(props.showPartEdges === true);
      emit("partsLoaded", parts, buildPartTree(model));
      console.log("Модель загружена успешно, деталей:", parts.length);
    },
    undefined,
    (error) => {
      console.error("Ошибка загрузки модели:", error);
      console.error("Путь к модели:", absolutePath);
      console.error("Оригинальный путь:", props.modelPath);
    },
  );
}

function animate() {
  animationId = requestAnimationFrame(animate);

  // Часы читаются каждый кадр, в том числе на паузе: иначе первый getDelta()
  // после снятия паузы проглотит всю паузу. Скачки из фоновой вкладки
  // ограничиваем, чтобы модель не прыгала вперёд.
  const delta = Math.min(clock.getDelta(), 0.1);
  if (mixer && currentAction && props.isAnimationPlaying) {
    mixer.update(delta);
    edgePoseVersion++;
    emit("animationTimeUpdate", currentAction.time);
  }

  controls.update();
  partEdges?.update(edgePoseVersion);
  renderer.render(scene, camera);
}

function onWindowResize() {
  if (!containerRef.value) return;

  camera.aspect =
    containerRef.value.clientWidth / containerRef.value.clientHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(
    containerRef.value.clientWidth,
    containerRef.value.clientHeight,
  );
}

function onCanvasClick(event: MouseEvent) {
  if (!containerRef.value || !model) return;

  const rect = containerRef.value.getBoundingClientRect();
  mouse.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
  mouse.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;

  raycaster.setFromCamera(mouse, camera);

  const intersects = raycaster
    .intersectObjects(model.children, true)
    .filter((hit) => isEffectivelyVisible(hit.object));

  if (intersects.length > 0 && intersects[0]) {
    const clickedMesh = intersects[0].object as THREE.Mesh;
    const part = parts.find((p) => p.mesh === clickedMesh);

    if (part) {
      emit("partClick", part);
    }
  }
}

function highlightPart(part: ModelPart | null) {
  // Сбросить предыдущее выделение
  parts.forEach((p) => {
    if (p.mesh) {
      const originalMat = (p.mesh as any).originalMaterial;
      p.mesh.material = originalMat.clone();
      // Сохранить все важные свойства материала
      p.mesh.material.transparent = originalMat.transparent;
      p.mesh.material.opacity = originalMat.opacity;
      p.mesh.material.side = originalMat.side;
      p.mesh.material.needsUpdate = true;
    }
  });

  // Выделить новую деталь
  if (part && part.mesh) {
    const originalMat = (part.mesh as any).originalMaterial;
    const highlightMaterial = originalMat.clone();
    highlightMaterial.emissive = new THREE.Color(0x4a90e2);
    highlightMaterial.emissiveIntensity = 0.3;
    // Сохранить прозрачность
    highlightMaterial.transparent = originalMat.transparent;
    highlightMaterial.opacity = originalMat.opacity;
    highlightMaterial.side = originalMat.side;
    highlightMaterial.needsUpdate = true;
    part.mesh.material = highlightMaterial;
  }
}

function updateOrbitTarget(part: ModelPart | null) {
  if (!controls) return;

  if (!props.focusOnSelectedPart || !part?.mesh) {
    controls.target.copy(defaultOrbitTarget);
    controls.update();
    return;
  }

  // Обновляем матрицы мира на случай анимаций/перемещений
  part.mesh.updateWorldMatrix(true, false);

  const box = new THREE.Box3().setFromObject(part.mesh);
  const center = box.getCenter(new THREE.Vector3());

  // OrbitControls вращает камеру вокруг controls.target
  controls.target.copy(center);
  controls.update();
}

function applyTexturePack(pack: TexturePack) {
  const textureLoader = new THREE.TextureLoader();
  const toAbsoluteTexturePath = (texturePath: string) =>
    texturePath.startsWith("http")
      ? texturePath
      : new URL(texturePath, document.baseURI).href;
  const aliases = pack.textureMap ?? {};
  const buildTextureCandidates = (
    part: ModelPart,
    suffixes: string[],
    useSourceTexture = false,
  ) => {
    // baseColor в пакетах ed4m назван по исходной картинке, а дополнительные
    // PBR-мапы — по имени материала. Ограничиваем подбор по картинке только
    // цветом, иначе каждый материал генерировал бы лишние 404-запросы.
    const keys = useSourceTexture
      ? getTextureLookupNames(part.materialName, part.textureSource, aliases)
      : getTextureLookupNames(part.materialName, undefined, aliases);
    const seen = new Set<string>();
    const paths: string[] = [];
    for (const key of keys) {
      for (const suffix of suffixes) {
        const candidate = `${pack.path}/${key}${suffix}`;
        if (!seen.has(candidate)) {
          seen.add(candidate);
          paths.push(candidate);
        }
      }
    }
    return paths;
  };
  const loadFirstAvailableTexture = (
    texturePaths: string[],
    onLoad: (texture: THREE.Texture) => void,
    onMissing?: () => void,
    attempt = 0,
  ) => {
    if (attempt >= texturePaths.length) {
      onMissing?.();
      return;
    }

    const texturePath = texturePaths[attempt];
    if (!texturePath) {
      onMissing?.();
      return;
    }

    const absoluteTexturePath = toAbsoluteTexturePath(texturePath);

    textureLoader.load(
      absoluteTexturePath,
      (texture) => onLoad(texture),
      undefined,
      () =>
        loadFirstAvailableTexture(texturePaths, onLoad, onMissing, attempt + 1),
    );
  };
  const applyPbrTexturesToPart = (part: ModelPart) => {
    if (!part.mesh) return;

    const baseMaterial =
      (part.mesh as any).baseMaterial ?? (part.mesh as any).originalMaterial;
    const material = baseMaterial.clone();

    material.transparent = baseMaterial.transparent;
    material.opacity = baseMaterial.opacity;
    material.side = baseMaterial.side;
    material.alphaTest = baseMaterial.alphaTest;
    material.depthWrite = baseMaterial.depthWrite;

    part.mesh.material = material;
    (part.mesh as any).originalMaterial = material;

    loadFirstAvailableTexture(
      buildTextureCandidates(
        part,
        [
          "_baseColor.png",
          "_baseColor.jpg",
          "_albedo.png",
          "_albedo.jpg",
        ],
        true,
      ),
      (texture) => {
        texture.colorSpace = THREE.SRGBColorSpace;
        texture.flipY = false;
        material.map = texture;
        material.needsUpdate = true;
      },
      () => {
        // Только для деталей с исходной текстурой: у остальных отсутствие
        // файла в пакете ожидаемо, и предупреждение было бы шумом.
        if (!part.textureSource) return;
        console.warn(
          `[текстур-пак] ${pack.name}: нет baseColor для "${part.name}" ` +
            `(материал "${part.materialName}", исходная текстура "${part.textureSource}")`,
        );
      },
    );

    loadFirstAvailableTexture(
      buildTextureCandidates(part, ["_metallic.png", "_metallic.jpg"]),
      (texture) => {
        texture.flipY = false;
        material.metalness = 1;
        material.metalnessMap = texture;
        material.needsUpdate = true;
      },
    );

    loadFirstAvailableTexture(
      buildTextureCandidates(part, [
        "_roughness.png",
        "_roughness.jpg",
      ]),
      (texture) => {
        texture.flipY = false;
        material.roughness = 1;
        material.roughnessMap = texture;
        material.needsUpdate = true;
      },
    );

    loadFirstAvailableTexture(
      buildTextureCandidates(part, ["_normal.png", "_normal.jpg"]),
      (texture) => {
        texture.flipY = false;
        material.normalMap = texture;
        material.needsUpdate = true;
      },
    );

    loadFirstAvailableTexture(
      buildTextureCandidates(part, ["_opacity.png", "_opacity.jpg"]),
      (texture) => {
        texture.flipY = false;
        material.alphaMap = texture;
        material.transparent = true;
        material.depthWrite = false;
        material.needsUpdate = true;
      },
    );
  };

  console.log(`Применяю текстур-пак: ${pack.name} (${pack.path})`);
  console.log(`Всего деталей: ${parts.length}`);

  parts.forEach((part) => {
    if (part.mesh) {
      applyPbrTexturesToPart(part);
      return;

      const texturePath = `${pack.path}/${part.materialName}_baseColor.png`;
      const absoluteTexturePath = texturePath.startsWith("http")
        ? texturePath
        : new URL(texturePath, document.baseURI).href;

      console.log(
        `Деталь: ${part.name}, Материал: ${part.materialName}, Путь: ${absoluteTexturePath}`,
      );

      textureLoader.load(
        absoluteTexturePath,
        (texture) => {
        if (part.mesh) {
            console.log(
              `✓ Текстура загружена для ${part.name} (${part.materialName})`,
            );

          const originalMat = (part.mesh as any).originalMaterial;
          const material = originalMat.clone();

            // Правильно настраиваем текстуру
          texture.colorSpace = THREE.SRGBColorSpace;
            texture.flipY = false; // Для GLTF текстур

          material.map = texture;
            // Сохранить все важные свойства
            material.transparent = originalMat.transparent;
            material.opacity = originalMat.opacity;
            material.side = originalMat.side;
            material.alphaTest = originalMat.alphaTest;
            material.depthWrite = originalMat.depthWrite;
          material.needsUpdate = true;

          part.mesh.material = material;
          (part.mesh as any).originalMaterial = material;
        }
        },
        undefined,
        (_error) => {
          console.warn(
            `✗ Не удалось загрузить текстуру для ${part.name} (${part.materialName}): ${absoluteTexturePath}`,
          );
        },
      );
    }
  });
}

/** Узел виден, только если виден он сам и все его предки. */
function isEffectivelyVisible(object: THREE.Object3D | null): boolean {
  for (let o = object; o; o = o.parent) {
    if (!o.visible) return false;
  }
  return true;
}

/** Иерархия модели один в один с файлом: группы, кости и меши. */
function buildPartTree(root: THREE.Object3D): PartNode[] {
  return root.children.map((child) => ({
    id: child.uuid,
    name: child.name || child.type,
    isMesh: child instanceof THREE.Mesh,
    children: buildPartTree(child),
  }));
}

function updatePartsVisibility(hiddenNodeIds: Set<string>) {
  // Скрытие узла прячет всё его поддерево (так работает Object3D.visible).
  model?.traverse((object) => {
    object.visible = !hiddenNodeIds.has(object.uuid);
  });
  parts.forEach((part) => {
    part.visible = isEffectivelyVisible(part.mesh ?? null);
  });
}
</script>

<style scoped>
.viewer-container {
  width: 100%;
  height: 100%;
  position: relative;
}

/* Стили тултипа */
.model-tooltip {
  position: absolute;
  z-index: 1000;
  pointer-events: none; /* Чтобы тултип не мешал рейкасту */
  background: rgba(28, 28, 28, 0.9);
  color: white;
  padding: 8px 12px;
  border-radius: 6px;
  font-size: 13px;
  box-shadow: 0 4px 12px rgba(0, 0, 0, 0.3);
  border: 1px solid rgba(255, 255, 255, 0.1);
  max-width: 200px;
}

.tooltip-name {
  font-weight: 600;
  color: #4a90e2;
  margin-bottom: 2px;
}

.tooltip-desc {
  font-size: 11px;
  color: #ccc;
  line-height: 1.3;
}
</style>
