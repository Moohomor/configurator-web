/**
 * Ключ подбора файла из текстур-пака.
 *
 * glTF позволяет разным материалам ссылаться на одно изображение: у ed4m
 * 33 материала используют 15 картинок, и, например, `Mat_streakc.032`
 * (левая дверь) ссылается на `Mat_streakc.029_baseColor.png`. Файлы пака
 * названы по картинке, а не по материалу, поэтому поиск по `material.name`
 * пропускает такие детали — переключатель цвета меняет только часть модели.
 *
 * GLTFLoader сохраняет URI картинки в `texture.name` (GLTFLoader.js:3219).
 * Используем его первым, имя материала оставляем фолбэком для GLB со
 * встроенными текстурами, где `texture.name` пустой.
 *
 * У моделей со встроенными картинками (tem23, ivolga3) имена материалов
 * кириллические, а файлы пака переименованы в ASCII. Явный `textureMap`
 * из каталога сопоставляет имя материала с ASCII-именем файла.
 */
const TEXTURE_SUFFIXES = [
  "baseColor",
  "albedo",
  "diffuse",
  "color",
  "opacity",
  "normal",
  "metallic",
  "roughness",
  "occlusion",
  "emissive",
  "ao",
];

export function getTextureLookupNames(
  materialName: string,
  sourceTextureName?: string,
  aliases: Record<string, string> = {},
): string[] {
  const baseKeys: string[] = [];

  if (sourceTextureName) {
    const file = sourceTextureName.split(/[\\/]/).pop() ?? sourceTextureName;
    const stem = file.replace(/\.(png|jpe?g|webp|ktx2|tga)$/i, "");
    const lower = stem.toLowerCase();
    const suffix = TEXTURE_SUFFIXES.find((s) =>
      lower.endsWith(`_${s.toLowerCase()}`),
    );
    const key = suffix ? stem.slice(0, -(suffix.length + 1)) : stem;
    if (key) baseKeys.push(key);
  }

  if (materialName && !baseKeys.includes(materialName)) {
    baseKeys.push(materialName);
  }

  // Явный алиас идёт первым: под ним лежат переименованные в ASCII файлы.
  // Само имя материала остаётся запасным ключом для старых паков.
  const keys: string[] = [];
  for (const base of baseKeys) {
    const alias = aliases[base];
    if (alias && !keys.includes(alias)) keys.push(alias);
    if (!keys.includes(base)) keys.push(base);
  }
  return keys;
}
