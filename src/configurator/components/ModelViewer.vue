<template>
  <div ref="containerRef" class="viewer-container">
    <div class="render-options" @click.stop @pointerdown.stop @mousemove.stop>
      <label v-if="aoAvailable" title="Контактное затенение деталей (GTAO)">
        <input v-model="ambientOcclusion" type="checkbox" /> AO
      </label>
      <label title="Координатная сетка пола">
        <input v-model="showGrid" type="checkbox" /> Сетка
      </label>
    </div>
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
import { DaylightRendering } from "../rendering/daylight";

interface Props {
  modelPath: string;
  selectedPart: ModelPart | null;
  selectedTexturePack: TexturePack | null;
  /** id скрытых узлов иерархии (Object3D.uuid). */
  hiddenNodeIds: Set<string>;
  focusOnSelectedPart?: boolean;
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
let daylight: DaylightRendering;
let resizeObserver: ResizeObserver | undefined;
let disposed = false;
let modelRadius = 2;
// GTAO дорогой (несколько полноэкранных проходов на кадр): по умолчанию
// выключен, пользователь включает флажком AO на поддерживаемых GPU.
const ambientOcclusion = ref(false);
const aoAvailable = ref(false);
const showGrid = ref(false);

const hoveredPart = ref<ModelPart | null>(null);
const tooltipPos = reactive({ x: 0, y: 0 });

// Переменные для анимации
let mixer: THREE.AnimationMixer | null = null;
let currentAction: THREE.AnimationAction | null = null;
let currentDuration = 0;
let clock: THREE.Clock;

const parts: ModelPart[] = [];
// Базовый pivot — центр габаритов загруженной модели.
const defaultOrbitTarget = new THREE.Vector3(0, 0, 0);

onMounted(() => {
  clock = new THREE.Clock();
  initScene();
  loadModel();
  animate();
  window.addEventListener("resize", onWindowResize);
  if (containerRef.value && typeof ResizeObserver !== "undefined") {
    resizeObserver = new ResizeObserver(onWindowResize);
    resizeObserver.observe(containerRef.value);
  }
  containerRef.value?.addEventListener("click", onCanvasClick);
  containerRef.value?.addEventListener("mousemove", onMouseMove);
});

onBeforeUnmount(() => {
  disposed = true;
  resizeObserver?.disconnect();
  window.removeEventListener("resize", onWindowResize);
  containerRef.value?.removeEventListener("click", onCanvasClick);
  containerRef.value?.removeEventListener("mousemove", onMouseMove);
  
  cancelAnimationFrame(animationId);
  if (mixer) {
    mixer.stopAllAction();
    mixer.removeEventListener("finished", onAnimationFinished);
  }
  daylight?.dispose();
  if (model) disposeModel(model);
  lightSprite?.material.map?.dispose();
  lightSprite?.material.dispose();
  lightLine?.geometry.dispose();
  (lightLine?.material as THREE.Material | undefined)?.dispose();
  directionalLight?.shadow.dispose();
  controls?.dispose();
  renderer?.dispose();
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

// Координаты UI задают направление; дистанция и shadow frustum зависят
// от масштаба модели, поэтому работают и на редукторе, и на локомотиве.
function updateKeyLight() {
  if (!directionalLight) return;
  const pos = props.lightPosition ?? { x: 5, y: 10, z: 7 };
  const direction = new THREE.Vector3(pos.x, pos.y, pos.z);
  if (direction.lengthSq() < 1e-6) direction.set(0, 1, 0);
  // Не допускаем вырожденной тени при строго горизонтальном направлении.
  direction.y = Math.max(direction.y, direction.length() * 0.06);
  directionalLight.target.position.copy(defaultOrbitTarget);
  directionalLight.position.copy(defaultOrbitTarget).addScaledVector(direction.normalize(), modelRadius * 3);
  const shadowCamera = directionalLight.shadow.camera;
  const extent = modelRadius * 1.65;
  shadowCamera.left = shadowCamera.bottom = -extent;
  shadowCamera.right = shadowCamera.top = extent;
  shadowCamera.near = modelRadius * 0.05;
  shadowCamera.far = modelRadius * 7;
  shadowCamera.updateProjectionMatrix();
  directionalLight.shadow.normalBias = modelRadius * 0.0015;
  if (lightSprite) {
    lightSprite.position.copy(directionalLight.position);
    lightSprite.scale.set(modelRadius * 0.23, modelRadius * 0.23, 1);
  }
  if (lightLine) {
    const positions = lightLine.geometry.attributes.position as THREE.BufferAttribute;
    const p = directionalLight.position;
    positions.setXYZ(0, p.x, p.y, p.z);
    positions.setXYZ(1, defaultOrbitTarget.x, defaultOrbitTarget.y, defaultOrbitTarget.z);
    positions.needsUpdate = true;
    lightLine.geometry.computeBoundingSphere();
    const mat = lightLine.material as THREE.LineDashedMaterial;
    mat.dashSize = modelRadius * 0.12;
    mat.gapSize = modelRadius * 0.08;
    lightLine.computeLineDistances();
  }
}
watch(() => props.lightPosition, updateKeyLight, { deep: true });
watch(showGrid, (visible) => daylight?.setGrid(visible));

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
    Math.max(1, containerRef.value.clientWidth) / Math.max(1, containerRef.value.clientHeight),
    0.1,
    1000,
  );
  camera.position.set(5, 3, 5);

  // Renderer
  renderer = new THREE.WebGLRenderer({ antialias: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
  renderer.setSize(
    Math.max(1, containerRef.value.clientWidth),
    Math.max(1, containerRef.value.clientHeight),
  );
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap; // Для красивых мягких краев тени
  containerRef.value.appendChild(renderer.domElement);

  // Controls
  controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;
  controls.dampingFactor = 0.05;

  // Основной свет + дневное окружение, отражения и заполняющие источники.
  directionalLight = new THREE.DirectionalLight(0xfff3e2, 2.2);
  directionalLight.castShadow = true;
  directionalLight.shadow.mapSize.set(2048, 2048);
  directionalLight.shadow.bias = -0.00015;
  scene.add(directionalLight, directionalLight.target);
  daylight = new DaylightRendering(renderer, scene, camera);
  aoAvailable.value = daylight.aoAvailable;

  // Хелпер источника света (спрайт + линия к центру)
  lightHelperGroup = new THREE.Group();
  lightHelperGroup.userData.skipAmbientOcclusion = true;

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

  updateKeyLight();

  // Raycaster for picking
  raycaster = new THREE.Raycaster();
  mouse = new THREE.Vector2();
}

/** В исходном GLB редуктора нет ни одного материала. Нейтральная
 *  металлическая подложка для демонстрации; импортированные материалы и
 *  будущие авторские текстуры имеют приоритет. Сам GLB не меняется. */
function applyReducerFallback(mesh: THREE.Mesh) {
  const material = mesh.material;
  if (!(material instanceof THREE.MeshStandardMaterial) || material.name ||
      material.map || material.vertexColors || material.normalMap || material.roughnessMap ||
      material.metalnessMap || material.aoMap) return;
  // GLTFLoader использует белый материал с metalness=1/roughness=1,
  // когда primitive.material отсутствует. Не трогаем заданные материалы.
  if (!material.color.equals(new THREE.Color(0xffffff)) ||
      material.metalness !== 1 || material.roughness !== 1) return;
  const fallback = material.clone();
  const name = mesh.name.toLowerCase();
  fallback.name = "Металл (базовый)";
  fallback.color.setHex(0xa6adb5);
  fallback.metalness = 0.72;
  fallback.roughness = 0.37;
  if (name.includes("корпус") || name.includes("крышка")) {
    fallback.name = "Корпус (базовый)";
    fallback.color.setHex(0x747f89);
    fallback.metalness = 0.45;
    fallback.roughness = 0.6;
  } else if (name.includes("манжет")) {
    fallback.name = "Уплотнение (базовое)";
    fallback.color.setHex(0x35383b);
    fallback.metalness = 0;
    fallback.roughness = 0.85;
  }
  mesh.material = fallback;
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

/** Освобождаем GPU-ресурсы при переходе между уроками, включая поздний GLTF load. */
function disposeModel(root: THREE.Object3D) {
  const geometries = new Set<THREE.BufferGeometry>();
  const materials = new Set<THREE.Material>();
  const textures = new Set<THREE.Texture>();
  root.traverse((object) => {
    if (!(object instanceof THREE.Mesh)) return;
    geometries.add(object.geometry);
    for (const source of [object.material, (object as any).baseMaterial, (object as any).originalMaterial]) {
      for (const material of Array.isArray(source) ? source : [source]) {
        if (!(material instanceof THREE.Material)) continue;
        materials.add(material);
        Object.values(material).forEach((value) => {
          if (value instanceof THREE.Texture) textures.add(value);
        });
      }
    }
  });
  textures.forEach((texture) => texture.dispose());
  materials.forEach((material) => material.dispose());
  geometries.forEach((geometry) => geometry.dispose());
}

/** Кадрирование без изменения масштаба модели и её анимационных данных. */
function fitModelView(box: THREE.Box3) {
  if (box.isEmpty()) return;
  const sphere = box.getBoundingSphere(new THREE.Sphere());
  modelRadius = Math.max(sphere.radius, 0.0001);
  defaultOrbitTarget.copy(sphere.center);
  const vertical = THREE.MathUtils.degToRad(camera.fov * 0.5);
  const horizontal = Math.atan(Math.tan(vertical) * camera.aspect);
  const distance = modelRadius * 1.12 / Math.sin(Math.min(vertical, horizontal));
  camera.near = modelRadius * 0.005;
  camera.far = Math.max(modelRadius * 120, distance * 10);
  camera.position.copy(defaultOrbitTarget).addScaledVector(
    new THREE.Vector3(1, 0.65, 1.2).normalize(), distance,
  );
  camera.updateProjectionMatrix();
  controls.target.copy(defaultOrbitTarget);
  controls.minDistance = modelRadius * 0.04;
  controls.maxDistance = Math.max(modelRadius * 12, distance * 2);
  controls.update();
  daylight.fit(modelRadius, defaultOrbitTarget);
  updateKeyLight();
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
      if (disposed) { disposeModel(gltf.scene); return; }
      model = gltf.scene;

      // Извлечь все детали модели
      model.traverse((child) => {
        if (child instanceof THREE.Mesh) {
          child.castShadow = true;
          child.receiveShadow = true;
          applyEmbeddedVertexColors(child);
          if (props.modelPath.includes("models/reductor/") && !gltf.parser.json.materials?.length) {
            applyReducerFallback(child);
          }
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
      model.updateMatrixWorld(true);
      fitModelView(new THREE.Box3().setFromObject(model));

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
    emit("animationTimeUpdate", currentAction.time);
  }

  controls.update();
  daylight.render(camera, Boolean(model) && ambientOcclusion.value);
}

function onWindowResize() {
  if (!containerRef.value || disposed || !renderer) return;
  const width = Math.max(1, containerRef.value.clientWidth);
  const height = Math.max(1, containerRef.value.clientHeight);
  camera.aspect = width / height;
  camera.updateProjectionMatrix();
  renderer.setSize(width, height);
  daylight.resize(width, height);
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
      (texture) => { if (disposed) texture.dispose(); else onLoad(texture); },
      undefined,
      () => { if (!disposed) loadFirstAvailableTexture(texturePaths, onLoad, onMissing, attempt + 1); },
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
  overflow: hidden;
}
.render-options {
  position: absolute;
  top: 10px;
  left: 50%;
  transform: translateX(-50%);
  z-index: 3;
  display: flex;
  gap: 12px;
  padding: 6px 12px;
  border: 1px solid rgba(100, 116, 139, 0.3);
  border-radius: 8px;
  background: rgba(255, 255, 255, 0.9);
  color: #263445;
  font-size: 13px;
  white-space: nowrap;
}
.render-options label { display: flex; align-items: center; gap: 4px; cursor: pointer; }
.render-options input { accent-color: #2563eb; }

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
