import { expect, test } from "@playwright/test";
import * as THREE from "three";
import { LineSegments2 } from "three/addons/lines/LineSegments2.js";
import { EDGE_BASE_WIDTH, EDGE_MIN_WIDTH, EDGE_MAX_WIDTH, edgeWidth, PartEdges } from "../src/configurator/rendering/partEdges";

test("контуры не содержат диагоналей граней и не меняют модель", async () => {
  const scene = new THREE.Scene();
  const model = new THREE.Group();
  const nested = new THREE.Group();
  const geometry = new THREE.BoxGeometry(1, 1, 1);
  const material = new THREE.MeshStandardMaterial();
  const mesh = new THREE.Mesh(geometry, material);
  scene.add(model);
  model.add(nested);
  nested.add(mesh);
  const contours = new PartEdges(scene, model);
  const group = scene.getObjectByName("part-edges")!;
  expect(group.visible).toBe(false);
  expect(group.children).toHaveLength(0);

  await contours.setEnabled(true);
  const line = group.children[0] as LineSegments2;
  // Куб: 12 инстансов-сегментов, без шести диагоналей граней.
  expect(line.geometry.getAttribute("instanceStart").count).toBe(12);
  expect(line.material.worldUnits).toBe(false);
  expect(line.material.linewidth).toBeCloseTo(EDGE_BASE_WIDTH);
  expect(line.material.depthTest).toBe(true);
  expect(line.material.depthWrite).toBe(false);
  expect(mesh.geometry).toBe(geometry);
  expect(mesh.material).toBe(material);
  expect(mesh.children).toHaveLength(0);
  expect(nested.children).toHaveLength(1);

  // Вращение / сдвиг детали (в том числе из AnimationMixer).
  nested.position.set(1, 2, 3);
  mesh.rotation.y = Math.PI / 3;
  contours.update(1);
  expect(line.matrix.elements).toEqual(mesh.matrixWorld.elements);
  nested.visible = false;
  contours.update(1);
  expect(line.visible).toBe(false);
  nested.visible = true;
  contours.update(1);
  expect(line.visible).toBe(true);

  let disposed = false;
  let materialDisposed = false;
  line.geometry.addEventListener("dispose", () => { disposed = true; });
  line.material.addEventListener("dispose", () => { materialDisposed = true; });
  await contours.setEnabled(false);
  expect(group.children).toHaveLength(0);
  expect(group.visible).toBe(false);
  expect(disposed).toBe(true);
  expect(materialDisposed).toBe(true);
  await contours.setEnabled(true);
  expect(group.children).toHaveLength(1);
  contours.dispose();
  expect(scene.getObjectByName("part-edges")).toBeUndefined();
  geometry.dispose();
  material.dispose();
});

test("морф-анимация обновляет координаты рёбер", async () => {
  const scene = new THREE.Scene();
  const geometry = new THREE.PlaneGeometry(1, 1);
  const base = geometry.getAttribute("position");
  const morph = new Float32Array(base.count * 3);
  for (let i = 0; i < base.count; i++) {
    morph[i * 3] = base.getX(i);
    morph[i * 3 + 1] = base.getY(i);
    morph[i * 3 + 2] = 2;
  }
  geometry.morphAttributes.position = [new THREE.BufferAttribute(morph, 3)];
  const material = new THREE.MeshStandardMaterial();
  const mesh = new THREE.Mesh(geometry, material);
  scene.add(mesh);
  const contours = new PartEdges(scene, mesh);
  await contours.setEnabled(true);
  const line = scene.getObjectByName("part-edges")!.children[0] as LineSegments2;
  mesh.morphTargetInfluences![0] = 1;
  contours.update(1);
  for (const attribute of ["instanceStart", "instanceEnd"]) {
    const position = line.geometry.getAttribute(attribute);
    for (let i = 0; i < position.count; i++) expect(position.getZ(i)).toBeCloseTo(2);
  }
  contours.dispose();
  geometry.dispose();
  material.dispose();
});

test("скелетная анимация перемещает контуры вместе с мешем", async () => {
  const scene = new THREE.Scene();
  const geometry = new THREE.PlaneGeometry(1, 1);
  const count = geometry.getAttribute("position").count;
  const weights = new Float32Array(count * 4);
  for (let i = 0; i < count; i++) weights[i * 4] = 1;
  geometry.setAttribute("skinIndex", new THREE.Uint16BufferAttribute(new Uint16Array(count * 4), 4));
  geometry.setAttribute("skinWeight", new THREE.Float32BufferAttribute(weights, 4));
  const material = new THREE.MeshStandardMaterial();
  const mesh = new THREE.SkinnedMesh(geometry, material);
  const bone = new THREE.Bone();
  mesh.add(bone);
  scene.add(mesh);
  scene.updateMatrixWorld(true);
  const skeleton = new THREE.Skeleton([bone]);
  mesh.bind(skeleton);
  const contours = new PartEdges(scene, mesh);
  await contours.setEnabled(true);
  const line = scene.getObjectByName("part-edges")!.children[0] as LineSegments2;
  bone.position.z = 2;
  contours.update(1);
  for (const attribute of ["instanceStart", "instanceEnd"]) {
    const position = line.geometry.getAttribute(attribute);
    for (let i = 0; i < position.count; i++) expect(position.getZ(i)).toBeCloseTo(2);
  }
  contours.dispose();
  skeleton.dispose();
  geometry.dispose();
  material.dispose();
});

// Шов скелетной модели: общее ребро двух граней — дубли вершин в одних
// координатах, но с разными костями. Концы этого ребра обязаны следовать
// за своими костями по обе стороны шва, а не за первой вершиной с той же
// позицией (старый поиск по позиции давал обе стороны на одной кости).
test("концы ребра на шве следуют за своими костями", async () => {
  const scene = new THREE.Scene();
  // Общая грань-стык S0(0,0,0)-S1(0,1,0); грани развёрнуты на 90°.
  const positions = new Float32Array([
    0, 0, 0, 0, 1, 0, -1, 0.5, 0, // грань кости 0
    0, 0, 0, 0, 0.5, 1, 0, 1, 0,   // грань кости 1 (дубли S0/S1)
  ]);
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  const skinIndex = new Uint16Array(24);
  for (let i = 12; i < 24; i++) skinIndex[i] = 1; // вершины 3–5 — кость 1
  const weights = new Float32Array(24);
  for (let i = 0; i < 6; i++) weights[i * 4] = 1;
  geometry.setAttribute("skinIndex", new THREE.Uint16BufferAttribute(skinIndex, 4));
  geometry.setAttribute("skinWeight", new THREE.Float32BufferAttribute(weights, 4));
  const material = new THREE.MeshStandardMaterial();
  const mesh = new THREE.SkinnedMesh(geometry, material);
  const bone0 = new THREE.Bone();
  const bone1 = new THREE.Bone();
  mesh.add(bone0, bone1);
  scene.add(mesh);
  scene.updateMatrixWorld(true);
  const skeleton = new THREE.Skeleton([bone0, bone1]);
  mesh.bind(skeleton);

  const contours = new PartEdges(scene, mesh);
  await contours.setEnabled(true);
  const line = scene.getObjectByName("part-edges")!.children[0] as LineSegments2;

  bone0.position.z = 2;
  bone1.position.z = 5;
  contours.update(1);

  const zsAtY = (y: number): number[] => {
    const zs: number[] = [];
    for (const name of ["instanceStart", "instanceEnd"]) {
      const attr = line.geometry.getAttribute(name);
      for (let i = 0; i < attr.count; i++) {
        if (Math.abs(attr.getX(i)) < 1e-6 && Math.abs(attr.getY(i) - y) < 1e-6) {
          zs.push(attr.getZ(i));
        }
      }
    }
    return zs;
  };
  // Оба конца общего ребра на обеих костях.
  for (const y of [0, 1]) {
    const zs = zsAtY(y);
    expect(zs.some((z) => Math.abs(z - 2) < 1e-6), `y=${y}: кость 0`).toBe(true);
    expect(zs.some((z) => Math.abs(z - 5) < 1e-6), `y=${y}: кость 1`).toBe(true);
  }
  contours.dispose();
  skeleton.dispose();
  geometry.dispose();
  material.dispose();
});

test("ширина рёбер пропорциональна габаритам и масштабу каждой детали", async () => {
  const scene = new THREE.Scene();
  const root = new THREE.Group();
  const material = new THREE.MeshStandardMaterial();
  const small = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), material);
  const large = new THREE.Mesh(new THREE.BoxGeometry(4, 4, 4), material);
  const flat = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), material);
  const thin = new THREE.Mesh(new THREE.BoxGeometry(100, 1, 1), material);
  small.name = "small"; large.name = "large"; flat.name = "flat"; thin.name = "thin";
  root.add(small, large, flat, thin);
  scene.add(root);
  const contours = new PartEdges(scene, root);
  await contours.setEnabled(true);
  const width = (name: string) => (scene.getObjectByName(`edges:${name}`) as LineSegments2).material.linewidth;
  const initial = width("small");
  expect(width("large")).toBeGreaterThan(width("flat"));
  expect(width("flat")).toBeGreaterThan(initial);
  expect(width("thin")).toBeCloseTo(initial);
  small.rotation.set(0.7, 0.9, 0.2);
  small.position.set(7, 1, 8);
  contours.update(1);
  expect(width("small")).toBeCloseTo(initial);
  small.scale.setScalar(2);
  contours.update(2);
  expect(width("small")).toBeCloseTo(width("flat"));
  root.scale.setScalar(1000);
  contours.update(3);
  expect(width("large")).toBeCloseTo(EDGE_MAX_WIDTH);
  root.scale.setScalar(0.000001);
  contours.update(4);
  expect(width("small")).toBeCloseTo(EDGE_MIN_WIDTH);
  contours.dispose();
  for (const mesh of [small, large, flat, thin]) mesh.geometry.dispose();
  material.dispose();
});

test("отключение во время асинхронной сборки отменяет её без остатков", async () => {
  const scene = new THREE.Scene();
  const geometry = new THREE.BoxGeometry(1, 1, 1);
  const mesh = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial());
  scene.add(mesh);
  const contours = new PartEdges(scene, mesh);
  const group = scene.getObjectByName("part-edges")!;

  const pending = contours.setEnabled(true);
  await contours.setEnabled(false);
  await pending;

  expect(group.visible).toBe(false);
  expect(group.children).toHaveLength(0);
  contours.dispose();
  geometry.dispose();
  (mesh.material as THREE.Material).dispose();
});

test("толщина ограничена экранными пикселями и не зависит от единиц модели", () => {
  const identity = new THREE.Matrix4();
  expect(edgeWidth(new THREE.Vector3(1, 1, 1), identity, 1)).toBeCloseTo(EDGE_BASE_WIDTH);
  expect(edgeWidth(new THREE.Vector3(1000, 1000, 1000), identity, 1000)).toBeCloseTo(EDGE_BASE_WIDTH);
  expect(edgeWidth(new THREE.Vector3(1e-8, 1e-8, 1e-8), identity, 1)).toBe(EDGE_MIN_WIDTH);
  expect(edgeWidth(new THREE.Vector3(1e8, 1e8, 1e8), identity, 1)).toBe(EDGE_MAX_WIDTH);
});

test("редуктор: переключатель контуров и сброс не меняют дерево деталей", async ({ page }) => {
  await page.goto("/lesson-reductor.html");
  const rows = page.locator(".parts-tree .pt-row");
  await expect(rows.first()).toBeVisible({ timeout: 90_000 });
  const before = await rows.count();
  const checkbox = page.getByRole("checkbox", { name: "Включить ребра" });
  await expect(checkbox).not.toBeChecked();
  await checkbox.check();
  await expect(checkbox).toBeChecked();
  await expect(rows).toHaveCount(before);
  await checkbox.uncheck();
  await expect(checkbox).not.toBeChecked();
  await checkbox.check();
  await page.getByRole("button", { name: "Сбросить всё", exact: true }).click();
  await expect(checkbox).not.toBeChecked();
  await expect(rows).toHaveCount(before);
});
