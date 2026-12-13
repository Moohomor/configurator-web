import { expect, test } from "@playwright/test";

test("редуктор: настройки рендера не меняют дерево деталей и переживают resize", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto("/lesson-reductor.html");
  const viewer = page.locator(".viewer-container");
  await expect(viewer.locator("canvas")).toBeVisible();
  await expect(page.locator(".parts-tree .pt-row").first()).toBeVisible({ timeout: 90_000 });
  const rowCount = await page.locator(".parts-tree .pt-row").count();
  const grid = viewer.getByRole("checkbox", { name: "Сетка" });
  await expect(grid).not.toBeChecked();
  await grid.check();
  await expect(grid).toBeChecked();
  const ao = viewer.getByRole("checkbox", { name: "AO", exact: true });
  if (await ao.count()) {
    await expect(ao).toBeChecked();
    await ao.uncheck();
    await expect(ao).not.toBeChecked();
    await ao.check();
  }
  await page.setViewportSize({ width: 900, height: 700 });
  await expect(viewer.locator("canvas")).toBeVisible();
  await expect(page.locator(".parts-tree .pt-row")).toHaveCount(rowCount);
  await expect(grid).toBeChecked();
  expect(errors).toEqual([]);
});
