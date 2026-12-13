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

/** Извлекаем геометрические рёбра, а не wireframe всей триангуляции.
 * Храним пары концов сегментов: LineSegmentsGeometry рисует толстые линии
 * треугольниками, поэтому не зависит от ограничения WebGL linewidth=1. */
function makeEdges(mesh: THREE.Mesh): {
  positions: Float32Array;
  sourceIndices?: Uint32Array;
} {
  const edges = new THREE.EdgesGeometry(mesh.geometry, EDGE_ANGLE);
  try {
    const edgePosition = edges.getAttribute("position");
    const positions = new Float32Array(edgePosition.array);
    if (!(mesh instanceof THREE.SkinnedMesh) && !mesh.morphTargetInfluences?.length) {
      return { positions };
    }
    const position = mesh.geometry.getAttribute("position");
    const key = (attribute: typeof position, i: number) =>
      `${Math.fround(attribute.getX(i))},${Math.fround(attribute.getY(i))},${Math.fround(attribute.getZ(i))}`;
    const byPosition = new Map<string, number>();
    for (let i = 0; i < position.count; i++) {
      const k = key(position, i);
      if (!byPosition.has(k)) byPosition.set(k, i);
    }
    const sourceIndices = new Uint32Array(edgePosition.count);
    for (let i = 0; i < edgePosition.count; i++) {
      const source = byPosition.get(key(edgePosition, i));
      if (source === undefined) throw new Error("Не найдена исходная вершина ребра");
      sourceIndices[i] = source;
    }
    return { positions, sourceIndices };
  } finally {
    edges.dispose();
  }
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
  private referenceSize = 1;
  private readonly vertex = new THREE.Vector3();

  constructor(scene: THREE.Scene, private readonly root: THREE.Object3D) {
    this.group.name = "part-edges";
    this.group.visible = false;
    scene.add(this.group);
  }

  setEnabled(enabled: boolean): void {
    if (this.enabled === enabled) return;
    this.enabled = enabled;
    if (!enabled) {
      this.release();
      return;
    }
    this.root.updateWorldMatrix(true, false);
    this.root.updateMatrixWorld(true);
    this.root.traverse((object) => {
      if (!(object instanceof THREE.Mesh) || !object.geometry.getAttribute("position")) return;
      const { positions, sourceIndices } = makeEdges(object);
      if (!positions.length) return;
      const geometry = new LineSegmentsGeometry().setPositions(positions);
      if (sourceIndices) {
        const start = geometry.getAttribute("instanceStart") as THREE.InterleavedBufferAttribute;
        start.data.setUsage(THREE.DynamicDrawUsage);
      }
      if (!object.geometry.boundingBox) object.geometry.computeBoundingBox();
      const localSize = object.geometry.boundingBox!.getSize(new THREE.Vector3());
      const material = makeMaterial(EDGE_BASE_WIDTH);
      const line = new LineSegments2(geometry, material);
      line.name = `edges:${object.name}`;
      line.matrixAutoUpdate = false;
      line.renderOrder = 1;
      // Широкая линия может выступать за исходный bounding volume.
      line.frustumCulled = false;
      line.raycast = () => {};
      this.group.add(line);
      this.entries.push({ mesh: object, line, localSize, positions, sourceIndices, poseVersion: -1 });
    });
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
    this.enabled = false;
    this.release();
    this.group.removeFromParent();
  }
}
