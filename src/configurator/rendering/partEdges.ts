import * as THREE from "three";
import { LineMaterial } from "three/addons/lines/LineMaterial.js";
import { LineSegments2 } from "three/addons/lines/LineSegments2.js";
import { LineSegmentsGeometry } from "three/addons/lines/LineSegmentsGeometry.js";

// Угол между соседними гранями. Не рисуем внутренние диагонали
// треугольников и мелкие грани гладких поверхностей, как в CAD.
export const EDGE_ANGLE = 25;
// Экранные пиксели: контур не превращается в толстую трубку при зуме.
export const EDGE_MIN_WIDTH = 0.7;
export const EDGE_MAX_WIDTH = 1.65;
export const EDGE_BASE_WIDTH = 1.05;
export const EDGE_SIZE_EXPONENT = 0.28;

interface EdgeEntry {
  mesh: THREE.Mesh;
  line: LineSegments2;
  localSize: THREE.Vector3;
  // Индексы исходных вершин для скелетной / морф-анимации.
  sourceIndices?: Uint32Array;
  positions: Float32Array;
  poseVersion: number;
}

/** Считаем размер по локальным габаритам с учётом мирового масштаба.
 * Средний из трёх размеров не даёт длинным тонким деталям слишком толстые
 * рёбра, а плоским деталям — нулевую толщину. Вращение не меняет ширину. */
export function characteristicSize(size: THREE.Vector3, worldMatrix: THREE.Matrix4): number {
  const e = worldMatrix.elements;
  const x = size.x * Math.hypot(e[0]!, e[1]!, e[2]!);
  const y = size.y * Math.hypot(e[4]!, e[5]!, e[6]!);
  const z = size.z * Math.hypot(e[8]!, e[9]!, e[10]!);
  const largest = Math.max(x, y, z);
  const middle = Math.max(Math.min(x, y), Math.min(y, z), Math.min(z, x));
  // Вырожденная линейная геометрия тоже получает ненулевую ширину.
  const characteristic = middle > 0 ? middle : largest;
  return characteristic > 0 && Number.isFinite(characteristic)
    ? characteristic : 0;
}

/** Размер детали относительно типичной детали модели, а не единиц GLTF.
 * Суб-линейный рост и пределы сохраняют читаемость мелких деталей и
 * не позволяют крупным деталям перекрывать поверхности. */
export function edgeWidth(size: THREE.Vector3, worldMatrix: THREE.Matrix4, referenceSize: number): number {
  const characteristic = characteristicSize(size, worldMatrix);
  if (!(characteristic > 0) || !(referenceSize > 0) || !Number.isFinite(referenceSize)) {
    return EDGE_MIN_WIDTH;
  }
  return THREE.MathUtils.clamp(
    EDGE_BASE_WIDTH * Math.pow(characteristic / referenceSize, EDGE_SIZE_EXPONENT),
    EDGE_MIN_WIDTH, EDGE_MAX_WIDTH,
  );
}

function effectivelyVisible(object: THREE.Object3D): boolean {
  for (let node: THREE.Object3D | null = object; node; node = node.parent) {
    if (!node.visible) return false;
  }
  return true;
}

const CHUNK = 50_000;
const nextChunk = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

/** Извлекаем геометрические рёбра по топологии треугольников, а не wireframe
 * всей триангуляции. Ребро оставляем, если оно граничное (одна грань) или
 * угол между соседними гранями больше EDGE_ANGLE — как EdgesGeometry, но с
 * сохранением исходных индексов концов.
 *
 * Ключевой момент для анимированных мешей: дубли вершин «сшиваются» не просто
 * по позиции, а по полной деформации (позиция + skinIndex/skinWeight + морфы).
 * Совпадающие по месту вершины швов с разными весами костей остаются разными
 * представителями, и каждый конец ребра при скелетной/морф-анимации следует
 * за своей вершиной через getVertexPosition. Прежний вариант (EdgesGeometry +
 * поиск первой вершины с той же позицией) на швах выбирал произвольную сторону.
 *
 * Работа идёт чанками с уступкой главному потоку: на моделях под миллион
 * вершин синхронный проход по всем деталям морозил UI на секунды. shouldAbort
 * отменяет сборку (сняли флажок / размонтировали) — тогда возвращается null.
 * Храним пары концов сегментов: LineSegmentsGeometry рисует толстые линии
 * треугольниками, поэтому не зависит от ограничения WebGL linewidth=1. */
async function extractEdges(
  mesh: THREE.Mesh,
  shouldAbort: () => boolean,
): Promise<{ positions: Float32Array; sourceIndices?: Uint32Array } | null> {
  const geometry = mesh.geometry;
  const position = geometry.getAttribute("position");
  const deformed =
    mesh instanceof THREE.SkinnedMesh || !!mesh.morphTargetInfluences?.length;
  const skinIndex = geometry.getAttribute("skinIndex");
  const skinWeight = geometry.getAttribute("skinWeight");
  const morphs = mesh.morphTargetInfluences?.length
    ? geometry.morphAttributes?.position
    : undefined;
  const f = (v: number) => Math.fround(v);

  // Сшивка вершин по деформации: reps[i] — представитель (первая вершина
  // с тем же ключом), именно его индекс храним в концах рёбер.
  const reps = new Uint32Array(position.count);
  const byKey = new Map<string, number>();
  for (let i = 0; i < position.count; i++) {
    if (i > 0 && i % CHUNK === 0) {
      if (shouldAbort()) return null;
      await nextChunk();
    }
    let key = `${f(position.getX(i))},${f(position.getY(i))},${f(position.getZ(i))}`;
    if (deformed && skinIndex && skinWeight) {
      key += `|${skinIndex.getX(i)},${skinIndex.getY(i)},${skinIndex.getZ(i)},${skinIndex.getW(i)}` +
        `|${f(skinWeight.getX(i))},${f(skinWeight.getY(i))},${f(skinWeight.getZ(i))},${f(skinWeight.getW(i))}`;
    }
    if (morphs) {
      for (const morph of morphs) {
        key += `|${f(morph.getX(i))},${f(morph.getY(i))},${f(morph.getZ(i))}`;
      }
    }
    const existing = byKey.get(key);
    if (existing === undefined) {
      byKey.set(key, i);
      reps[i] = i;
    } else {
      reps[i] = existing;
    }
  }

  const index = geometry.index;
  const faceCount = Math.floor((index ? index.count : position.count) / 3);
  const cosThreshold = Math.cos(THREE.MathUtils.degToRad(EDGE_ANGLE));
  interface EdgeRecord { u: number; v: number; nx: number; ny: number; nz: number; faces: number; sharp: boolean }
  const edges = new Map<string, EdgeRecord>();
  const pa = new THREE.Vector3();
  const pb = new THREE.Vector3();
  const pc = new THREE.Vector3();
  const u1 = new THREE.Vector3();
  const u2 = new THREE.Vector3();
  const normal = new THREE.Vector3();
  const vertexAt = (face: number, corner: number) =>
    index ? index.getX(face * 3 + corner) : face * 3 + corner;

  for (let face = 0; face < faceCount; face++) {
    if (face > 0 && face % CHUNK === 0) {
      if (shouldAbort()) return null;
      await nextChunk();
    }
    const a = vertexAt(face, 0);
    const b = vertexAt(face, 1);
    const c = vertexAt(face, 2);
    pa.set(position.getX(a), position.getY(a), position.getZ(a));
    pb.set(position.getX(b), position.getY(b), position.getZ(b));
    pc.set(position.getX(c), position.getY(c), position.getZ(c));
    u1.subVectors(pb, pa);
    u2.subVectors(pc, pa);
    normal.crossVectors(u1, u2);
    const len = normal.length();
    if (len === 0) continue;
    normal.multiplyScalar(1 / len);

    for (const [p, q] of [[a, b], [b, c], [c, a]] as const) {
      const ru = reps[p]!;
      const rv = reps[q]!;
      if (ru === rv) continue;
      const lo = Math.min(ru, rv);
      const hi = Math.max(ru, rv);
      const key = `${lo},${hi}`;
      const rec = edges.get(key);
      if (!rec) {
        edges.set(key, { u: lo, v: hi, nx: normal.x, ny: normal.y, nz: normal.z, faces: 1, sharp: false });
      } else {
        rec.faces++;
        if (rec.nx * normal.x + rec.ny * normal.y + rec.nz * normal.z < cosThreshold) {
          rec.sharp = true;
        }
      }
    }
  }

  const coords: number[] = [];
  const sources: number[] = [];
  for (const rec of edges.values()) {
    if (rec.faces > 1 && !rec.sharp) continue;
    for (const rep of [rec.u, rec.v]) {
      coords.push(position.getX(rep), position.getY(rep), position.getZ(rep));
      if (deformed) sources.push(rep);
    }
  }
  return {
    positions: new Float32Array(coords),
    sourceIndices: deformed ? new Uint32Array(sources) : undefined,
  };
}

function makeMaterial(width: number): LineMaterial {
  const material = new LineMaterial({
    color: 0x202830,
    linewidth: width,
    worldUnits: false,
    alphaToCoverage: true,
    depthTest: true,
    depthWrite: false,
    toneMapped: false,
  });
  // В r170 шейдер широких линий использует gl_Position = clip, а не
  // project_vertex. Малое смещение сохраняет отсечение задних рёбер.
  material.vertexShader = material.vertexShader.replace(
    "gl_Position = clip;",
    "gl_Position = clip;\n gl_Position.z -= 0.000006 * gl_Position.w;",
  );
  return material;
}

/** Независимый слой: не добавляет фиктивные детали в GLTF, дерево и raycaster.
 * Исходные материалы, текстуры, анимация и геометрия остаются нетронутыми. */
export class PartEdges {
  private readonly group = new THREE.Group();
  private readonly entries: EdgeEntry[] = [];
  private enabled = false;
  /** Токен текущей сборки: отключение/dispose инкрементируют его, и
   *  асинхронная сборка по старому токену молча прекращается. */
  private buildGeneration = 0;
  private referenceSize = 1;
  private readonly vertex = new THREE.Vector3();

  constructor(scene: THREE.Scene, private readonly root: THREE.Object3D) {
    this.group.name = "part-edges";
    this.group.visible = false;
    scene.add(this.group);
  }

  /** Сборка рёбер асинхронна и чанкована (см. extractEdges): на тяжёлых
   *  моделях синхронный проход по всем деталям морозил UI. Вызывающему
   *  промис можно не ждать — отключение в любой момент отменяет сборку,
   *  а группа остаётся скрытой до её завершения. */
  async setEnabled(enabled: boolean): Promise<void> {
    if (!enabled) {
      this.buildGeneration++;
      this.enabled = false;
      this.release();
      return;
    }
    if (this.enabled) return;
    this.enabled = true;
    const generation = ++this.buildGeneration;
    const stale = () => generation !== this.buildGeneration;

    this.root.updateWorldMatrix(true, false);
    this.root.updateMatrixWorld(true);
    const meshes: THREE.Mesh[] = [];
    this.root.traverse((object) => {
      if (object instanceof THREE.Mesh && object.geometry.getAttribute("position")) {
        meshes.push(object);
      }
    });

    for (const mesh of meshes) {
      if (stale()) return;
      let extracted: Awaited<ReturnType<typeof extractEdges>>;
      try {
        extracted = await extractEdges(mesh, stale);
      } catch (error) {
        console.warn(`part-edges: не удалось построить рёбра для "${mesh.name}"`, error);
        continue;
      }
      // После await могли выключить/уничтожить — ресурсы ещё не созданы.
      if (!extracted || stale()) return;
      const { positions, sourceIndices } = extracted;
      if (!positions.length) continue;
      const geometry = new LineSegmentsGeometry().setPositions(positions);
      if (sourceIndices) {
        const start = geometry.getAttribute("instanceStart") as THREE.InterleavedBufferAttribute;
        start.data.setUsage(THREE.DynamicDrawUsage);
      }
      if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
      const localSize = mesh.geometry.boundingBox!.getSize(new THREE.Vector3());
      const material = makeMaterial(EDGE_BASE_WIDTH);
      const line = new LineSegments2(geometry, material);
      line.name = `edges:${mesh.name}`;
      line.matrixAutoUpdate = false;
      line.renderOrder = 1;
      // Широкая линия может выступать за исходный bounding volume.
      line.frustumCulled = false;
      line.raycast = () => {};
      this.group.add(line);
      this.entries.push({ mesh, line, localSize, positions, sourceIndices, poseVersion: -1 });
      // Уступаем главному потоку между деталями, чтобы флажок успел
      // отрисоваться и кадр не зависал на всю сборку разом.
      await nextChunk();
    }
    if (stale()) return;

    // Медиана не даёт огромному корпусу или единичному микроболту
    // определять толщину всей модели. Фиксируем на время показа рёбер.
    const sizes = this.entries.map(({ mesh, localSize }) => characteristicSize(localSize, mesh.matrixWorld))
      .filter((size) => size > 0).sort((a, b) => a - b);
    const mid = Math.floor(sizes.length / 2);
    this.referenceSize = sizes.length === 0 ? 1 : sizes.length % 2
      ? sizes[mid]! : Math.sqrt(sizes[mid - 1]!) * Math.sqrt(sizes[mid]!);
    this.group.visible = true;
    this.update(0);
  }

  /** Вызывается после обновления AnimationMixer и до renderer.render. */
  update(poseVersion: number): void {
    if (!this.enabled) return;
    this.root.updateWorldMatrix(true, false);
    this.root.updateMatrixWorld(true);
    const vertex = this.vertex;
    for (const entry of this.entries) {
      const { mesh, line, localSize, positions, sourceIndices } = entry;
      line.visible = effectivelyVisible(mesh);
      if (!line.visible) continue;
      line.matrix.copy(mesh.matrixWorld);
      line.matrixWorldNeedsUpdate = true;
      line.material.linewidth = edgeWidth(localSize, mesh.matrixWorld, this.referenceSize);
      if (sourceIndices && entry.poseVersion !== poseVersion) {
        for (let i = 0; i < sourceIndices.length; i++) {
          mesh.getVertexPosition(sourceIndices[i]!, vertex);
          positions[i * 3] = vertex.x;
          positions[i * 3 + 1] = vertex.y;
          positions[i * 3 + 2] = vertex.z;
        }
        // В r170 setPositions сохраняет переданный Float32Array в общем
        // interleaved buffer. Обновляем его без пересоздания GPU-буфера.
        const start = line.geometry.getAttribute("instanceStart") as THREE.InterleavedBufferAttribute;
        start.data.needsUpdate = true;
        entry.poseVersion = poseVersion;
      }
    }
  }

  private release(): void {
    this.group.visible = false;
    for (const { line } of this.entries) {
      line.geometry.dispose();
      line.material.dispose();
    }
    this.group.clear();
    this.entries.length = 0;
  }

  dispose(): void {
    this.buildGeneration++;
    this.enabled = false;
    this.release();
    this.group.removeFromParent();
  }
}
