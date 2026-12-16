import { expect, test, type Page } from "@playwright/test";

/** Контрольная сумма уменьшенного кадра WebGL-canvas изнутри RAF-цикла.
 *  Скриншоты страницы здесь медленные (непрерывный RAF рендера), а
 *  drawImage в том же кадре читает ещё не сброшенный буфер. */
async function canvasHash(page: Page): Promise<number> {
  return page.evaluate(async () => {
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    const src = document.querySelector<HTMLCanvasElement>(".viewer-container canvas");
    if (!src) return -1;
    const c = document.createElement("canvas");
    c.width = 64;
    c.height = 36;
    const ctx = c.getContext("2d");
    if (!ctx) return -1;
    ctx.drawImage(src, 0, 0, 64, 36);
    const data = ctx.getImageData(0, 0, 64, 36).data;
    let sum = 0;
    for (let i = 0; i < data.length; i += 16) {
      sum = (sum + data[i]! * 3 + data[i + 1]! * 5 + data[i + 2]! * 7) >>> 0;
    }
    return sum;
  });
}

test("редуктор: настройки рендера не меняют дерево деталей и переживают resize", async ({ page }) => {
  // Первая компиляция шейдеров GTAO на программном GL в CI может быть долгой.
  test.setTimeout(300_000);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto("/lesson-reductor.html");
  const viewer = page.locator(".viewer-container");
  await expect(viewer.locator("canvas")).toBeVisible();
  await expect(page.locator(".parts-tree .pt-row").first()).toBeVisible({ timeout: 90_000 });
  const rowCount = await page.locator(".parts-tree .pt-row").count();
  const grid = viewer.getByRole("checkbox", { name: "Сетка" });
  // Сетка включена по умолчанию; прогоняем тумблер туда-обратно, чтобы
  // проверить переключение в обе стороны.
  await expect(grid).toBeChecked();
  await grid.uncheck();
  await expect(grid).not.toBeChecked();
  await grid.check();
  await expect(grid).toBeChecked();
  // Флажок AO обязан соответствовать реальной поддержке EXT_color_buffer_float:
  // раньше тест молча пропускал проверку, где расширения не было (например,
  // headless CI), и путь GTAO не упражнялся нигде. Теперь отсутствие флажка
  // без расширения — тоже проверяемое поведение, а при наличии расширения
  // дополнительно сверяем пиксели: отключение AO должно заметно менять картинку.
  const floatSupported = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    const gl = canvas.getContext("webgl2");
    return gl ? gl.getExtension("EXT_color_buffer_float") !== null : false;
  });
  const ao = viewer.getByRole("checkbox", { name: "AO", exact: true });
  if (floatSupported) {
    await expect(ao).toBeVisible();
    // AO включён по умолчанию.
    await expect(ao).toBeChecked();

    const before = await canvasHash(page);
    expect(before).toBeGreaterThan(0);

    await ao.uncheck();
    await expect(ao).not.toBeChecked();
    await expect
      .poll(async () => (await canvasHash(page)) !== before, { timeout: 60_000 })
      .toBe(true);
  } else {
    await expect(ao).toHaveCount(0);
  }
  await page.setViewportSize({ width: 900, height: 700 });
  await expect(viewer.locator("canvas")).toBeVisible();
  await expect(page.locator(".parts-tree .pt-row")).toHaveCount(rowCount);
  await expect(grid).toBeChecked();
  expect(errors).toEqual([]);
});
