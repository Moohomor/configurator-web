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
): string[] {
  const keys: string[] = [];

  if (sourceTextureName) {
    const file = sourceTextureName.split(/[\\/]/).pop() ?? sourceTextureName;
    const stem = file.replace(/\.(png|jpe?g|webp|ktx2|tga)$/i, "");
    const lower = stem.toLowerCase();
    const suffix = TEXTURE_SUFFIXES.find((s) =>
      lower.endsWith(`_${s.toLowerCase()}`),
    );
    const key = suffix ? stem.slice(0, -(suffix.length + 1)) : stem;
    if (key) keys.push(key);
  }

  if (materialName && !keys.includes(materialName)) keys.push(materialName);
  return keys;
}
