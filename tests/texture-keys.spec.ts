import { expect, test } from "@playwright/test";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { basename, join } from "node:path";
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

  test("алиас из каталога идёт первым, имя материала остаётся запасным", () => {
    expect(
      getTextureLookupNames("ЛОГО тмх", undefined, {
        "ЛОГО тмх": "tmh_logo",
      }),
    ).toEqual(["tmh_logo", "ЛОГО тмх"]);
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

  test("каждый пакет каталога покрывает материалы своей модели", () => {
    type Pack = {
      id: string;
      path: string;
      textureMap?: Record<string, string>;
    };
    type Entry = { id: string; path?: string; texturePacks?: Pack[] };

    const catalog = JSON.parse(
      readFileSync(join(process.cwd(), "src", "catalog", "models.json"), "utf8"),
    ) as Entry[];

    const readAsset = (rel: string): any => {
      const buffer = readFileSync(join(process.cwd(), "public", rel));
      if (!rel.endsWith(".glb")) return JSON.parse(buffer.toString("utf8"));
      let offset = 12;
      while (offset + 8 <= buffer.length) {
        const length = buffer.readUInt32LE(offset);
        const type = buffer.toString("ascii", offset + 4, offset + 8);
        if (type === "JSON") {
          return JSON.parse(
            buffer.toString("utf8", offset + 8, offset + 8 + length),
          );
        }
        offset += 8 + length;
      }
      throw new Error(`Нет JSON-чанка в ${rel}`);
    };

    const filesIn = (dir: string): string[] => {
      const found: string[] = [];
      for (const entry of readdirSync(dir)) {
        const full = join(dir, entry);
        if (statSync(full).isDirectory()) {
          found.push(...filesIn(full));
        } else {
          found.push(entry);
        }
      }
      return found;
    };

    const missed: string[] = [];
    let checked = 0;
    for (const model of catalog) {
      if (!model.path || !model.texturePacks?.length) continue;
      const asset = readAsset(model.path);
      const images: string[] = (asset.images ?? []).map(
        (image: { uri?: string }) => (image.uri ? basename(image.uri) : ""),
      );

      for (const pack of model.texturePacks) {
        const files = new Set(filesIn(join(process.cwd(), "public", pack.path)));
        for (const material of asset.materials ?? []) {
          const textureRef = material.pbrMetallicRoughness?.baseColorTexture;
          if (!textureRef) continue;
          checked += 1;
          const texture = asset.textures?.[textureRef.index];
          const source = texture ? images[texture.source] : undefined;
          const keys = getTextureLookupNames(
            material.name,
            source,
            pack.textureMap,
          );
          const found = keys.some((key) =>
            BASE_COLOR_SUFFIXES.some((suffix) => files.has(key + suffix)),
          );
          if (!found) {
            missed.push(`${model.id}/${pack.id}: ${material.name} [${keys.join("|")}]`);
          }
        }
      }
    }

    expect(checked).toBeGreaterThan(0);
    expect(missed).toEqual([]);
  });
});
