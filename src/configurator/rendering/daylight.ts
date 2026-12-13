import * as THREE from "three";
import { EffectComposer } from "three/addons/postprocessing/EffectComposer.js";
import { RenderPass } from "three/addons/postprocessing/RenderPass.js";
import { GTAOPass } from "three/addons/postprocessing/GTAOPass.js";
import { OutputPass } from "three/addons/postprocessing/OutputPass.js";

/** GTAO должен учитывать непрозрачную геометрию, а не стекло и UI-хелперы.
 *  Beauty-pass уже отрисовал их с исходными материалами. */
class OpaqueGTAOPass extends GTAOPass {
  render(renderer: THREE.WebGLRenderer, writeBuffer: THREE.WebGLRenderTarget,
    readBuffer: THREE.WebGLRenderTarget, deltaTime: number, maskActive: boolean) {
    const hidden: THREE.Object3D[] = [];
    this.scene.traverse((object) => {
      if (!object.visible) return;
      if (object.userData.skipAmbientOcclusion || object instanceof THREE.Sprite ||
          (object instanceof THREE.Mesh &&
            (Array.isArray(object.material) ? object.material : [object.material])
              .some((material: THREE.Material) => material.transparent || material.alphaTest > 0))) {
        hidden.push(object);
        object.visible = false;
      }
    });
    try {
      super.render(renderer, writeBuffer, readBuffer, deltaTime, maskActive);
    } finally {
      hidden.forEach((object) => { object.visible = true; });
    }
  }
}

/** Процедурная панорама: не требует сети, HDR-файлов или внешних лицензий.
 *  Для фона — мягкое небо; для IBL — HDR с широкими световыми отражениями. */
function makeSky(hdr: boolean): THREE.DataTexture {
  const width = 512, height = 256;
  const data = hdr ? new Uint16Array(width * height * 4) : new Uint8Array(width * height * 4);
  const horizon = new THREE.Color(0xe4e9ef);
  const zenith = new THREE.Color(0x91b3da);
  const ground = new THREE.Color(0x9ca6b1);
  const color = new THREE.Color();
  const sun = new THREE.Vector3(0.5, 0.8, 0.45).normalize();
  const fill = new THREE.Vector3(-0.75, 0.45, -0.5).normalize();
  const dir = new THREE.Vector3();
  for (let y = 0; y < height; y++) {
    const lat = ((y + 0.5) / height - 0.5) * Math.PI;
    const up = Math.sin(lat), horizontal = Math.cos(lat);
    for (let x = 0; x < width; x++) {
      const lon = ((x + 0.5) / width - 0.5) * 2 * Math.PI;
      dir.set(horizontal * Math.cos(lon), up, horizontal * Math.sin(lon));
      color.copy(horizon).lerp(up >= 0 ? zenith : ground, Math.pow(Math.abs(up), 0.65));
      if (hdr) {
        color.multiplyScalar(up >= 0 ? 1.15 : 0.65);
        const key = 5 * Math.pow(Math.max(0, dir.dot(sun)), 35);
        const rim = 1.8 * Math.pow(Math.max(0, dir.dot(fill)), 12);
        color.r += key + rim * 0.75;
        color.g += key * 0.91 + rim * 0.88;
        color.b += key * 0.79 + rim;
      }
      const i = (y * width + x) * 4;
      const encode = (v: number) => hdr ? THREE.DataUtils.toHalfFloat(v) : Math.round(THREE.MathUtils.clamp(v, 0, 1) * 255);
      data[i] = encode(color.r);
      data[i + 1] = encode(color.g);
      data[i + 2] = encode(color.b);
      data[i + 3] = encode(1);
    }
  }
  const texture = new THREE.DataTexture(data, width, height, THREE.RGBAFormat,
    hdr ? THREE.HalfFloatType : THREE.UnsignedByteType);
  texture.mapping = THREE.EquirectangularReflectionMapping;
  texture.colorSpace = THREE.LinearSRGBColorSpace;
  texture.minFilter = texture.magFilter = THREE.LinearFilter;
  texture.wrapS = THREE.RepeatWrapping;
  texture.needsUpdate = true;
  return texture;
}

export class DaylightRendering {
  readonly aoAvailable: boolean;
  private readonly sky: THREE.DataTexture;
  private environment: THREE.WebGLRenderTarget | null = null;
  private readonly floor: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshStandardMaterial>;
  private readonly grid: THREE.GridHelper;
  private readonly fill: THREE.DirectionalLight;
  private readonly rim: THREE.DirectionalLight;
  private composer: EffectComposer | null = null;
  private ao: OpaqueGTAOPass | null = null;
  private output: OutputPass | null = null;

  constructor(private readonly renderer: THREE.WebGLRenderer,
    private readonly scene: THREE.Scene, camera: THREE.PerspectiveCamera) {
    this.aoAvailable = renderer.extensions.has("EXT_color_buffer_float");
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.05;
    this.sky = makeSky(false);
    scene.background = this.sky;
    scene.backgroundIntensity = 1.05;
    // IBL-окружение не привязываем к EXT_color_buffer_float: без float-целей
    // (нет GTAO) PMREM строится из LDR-панорамы — мягкие отражения без
    // ярких солнечных бликов HDR-версии, зато код окружения работает и
    // проверяется на любом GPU, а не только там, где есть GTAO.
    {
      const hdr = this.aoAvailable ? makeSky(true) : null;
      const generator = new THREE.PMREMGenerator(renderer);
      this.environment = generator.fromEquirectangular(hdr ?? this.sky);
      scene.environment = this.environment.texture;
      scene.environmentIntensity = 0.8;
      hdr?.dispose();
      generator.dispose();
    }

    scene.add(new THREE.HemisphereLight(0xe4eeff, 0xb9a797, 0.85));
    this.fill = new THREE.DirectionalLight(0xdce9ff, 0.85);
    this.rim = new THREE.DirectionalLight(0xffeed9, 0.65);
    scene.add(this.fill, this.fill.target, this.rim, this.rim.target);

    this.floor = new THREE.Mesh(new THREE.PlaneGeometry(1, 1),
      new THREE.MeshStandardMaterial({ color: 0xb8c1ca, roughness: 0.92, metalness: 0, envMapIntensity: 0.4 }));
    this.floor.rotation.x = -Math.PI / 2;
    this.floor.receiveShadow = true;
    scene.add(this.floor);
    this.grid = new THREE.GridHelper(1, 40, 0x75889a, 0x96a6b5);
    const gridMaterial = this.grid.material as THREE.Material;
    gridMaterial.transparent = true;
    gridMaterial.opacity = 0.35;
    gridMaterial.depthWrite = false;
    this.grid.userData.skipAmbientOcclusion = true;
    this.grid.visible = false;
    scene.add(this.grid);

    if (this.aoAvailable) {
      this.composer = new EffectComposer(renderer);
      // MSAA для beauty-buffer: обычный antialias canvas не действует в composer.
      this.composer.renderTarget1.samples = Math.min(2, renderer.capabilities.maxSamples);
      this.composer.renderTarget2.samples = this.composer.renderTarget1.samples;
      this.composer.addPass(new RenderPass(scene, camera));
      this.ao = new OpaqueGTAOPass(scene, camera, 1, 1);
      this.ao.blendIntensity = 0.7;
      this.ao.updateGtaoMaterial({ samples: 16, distanceExponent: 1.5, scale: 1.2 });
      this.ao.updatePdMaterial({ radius: 5, samples: 12 });
      this.composer.addPass(this.ao);
      this.output = new OutputPass();
      this.composer.addPass(this.output);
    }
    this.fit(2, new THREE.Vector3());
  }

  fit(radius: number, center: THREE.Vector3) {
    const r = Math.max(radius, 0.0001);
    this.floor.scale.setScalar(r * 100);
    this.floor.position.y = -r * 0.002;
    this.grid.scale.setScalar(r * 8);
    this.grid.position.y = -r * 0.001;
    this.fill.position.copy(center).addScaledVector(new THREE.Vector3(-1, 0.8, 0.65), r * 3);
    this.rim.position.copy(center).addScaledVector(new THREE.Vector3(-0.4, 1.2, -1), r * 3);
    this.fill.target.position.copy(center);
    this.rim.target.position.copy(center);
    this.ao?.updateGtaoMaterial({ radius: r * 0.12, thickness: r * 0.22, screenSpaceRadius: false });
    this.ao?.updatePdMaterial({ depthPhi: r * 0.08 });
  }

  resize(width: number, height: number) {
    this.composer?.setSize(width, height);
  }

  setGrid(visible: boolean) { this.grid.visible = visible; }

  render(camera: THREE.Camera, ambientOcclusion: boolean) {
    if (this.composer && ambientOcclusion) this.composer.render();
    else this.renderer.render(this.scene, camera);
  }

  dispose() {
    this.ao?.dispose();
    // В three r170 GTAOPass.dispose() не освобождает эти два материала.
    this.ao?.gtaoMaterial.dispose();
    this.ao?.blendMaterial.dispose();
    this.output?.dispose();
    this.composer?.dispose();
    this.sky.dispose();
    this.environment?.dispose();
    this.floor.geometry.dispose();
    this.floor.material.dispose();
    this.grid.dispose();
  }
}
