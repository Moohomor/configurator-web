import { expect, test } from "@playwright/test";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { getTextureLookupNames } from "../src/configurator/textures/keys";

/**
 * Чистая логика подбора текстур-пака. Браузер не нужен: файлы читаются
 * напрямую из public/models, как это делает GLTFLoader при загрузке glTF.
 */
const MODEL_DIR = join(process.cwd(), "public", "models", "ed4m_car");
const BASE_COLOR_SUFFIXES = [
  "_baseColor.png",
  "_baseColor.jpg",
  "_albedo.png",
  "_albedo.jpg",
];

test.describe("ключи текстур-пака", () => {
  test("внешняя картинка даёт ключ по имени файла, а не по материалу", () => {
    expect(
      getTextureLookupNames(
        "Mat_streakc.032",
        "textures/Mat_streakc.029_baseColor.png",
      ),
    ).toEqual(["Mat_streakc.029", "Mat_streakc.032"]);
  });

  test("встроенная в GLB текстура фолбэка на имя материала", () => {
    expect(getTextureLookupNames("Kuzov", "")).toEqual(["Kuzov"]);
    expect(getTextureLookupNames("Wheels")).toEqual(["Wheels"]);
  });

  test("совпадающие ключи не дублируются", () => {
    expect(
      getTextureLookupNames(
        "Mat_streakc.029",
        "textures/Mat_streakc.029_baseColor.png",
      ),
    ).toEqual(["Mat_streakc.029"]);
  });

  test("каждый материал ed4m находит baseColor в обоих пакетах", () => {
    const gltf = JSON.parse(
      readFileSync(join(MODEL_DIR, "scene.gltf"), "utf8"),
    ) as {
      images: { uri?: string }[];
      textures: { source: number }[];
      materials: {
        name: string;
        pbrMetallicRoughness?: { baseColorTexture?: { index: number } };
      }[];
    };
    const images = gltf.images.map((image) => image.uri ?? "");
    const packs = ["red", "blue"].map((name) => ({
      name,
      files: new Set(readdirSync(join(MODEL_DIR, "text", name))),
    }));

    const missed: string[] = [];
    for (const material of gltf.materials) {
      const texture = material.pbrMetallicRoughness?.baseColorTexture;
      const gltfTexture = texture ? gltf.textures[texture.index] : undefined;
      const source = gltfTexture ? images[gltfTexture.source] : undefined;
      const keys = getTextureLookupNames(material.name, source);
      for (const pack of packs) {
        const found = keys.some((key) =>
          BASE_COLOR_SUFFIXES.some((suffix) => pack.files.has(key + suffix)),
        );
        if (!found) missed.push(`${pack.name}: ${material.name}`);
      }
    }

    expect(missed).toEqual([]);
    expect(gltf.materials.length).toBe(33);
  });
});
