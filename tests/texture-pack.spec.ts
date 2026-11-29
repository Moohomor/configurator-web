import { expect, test } from "@playwright/test";

/**
 * Регрессия ed4m: 33 материала ссылаются на 15 картинок, и часть дверей
 * использует общую текстуру с «чужим» именем (например, `Mat_streakc.032`
 * ссылается на `Mat_streakc.029_baseColor.png`). До исправления пакет
 * искался по имени материала, поэтому синий цвет менял только door1.
 */
test("синий пакет ed4m закрывает все материалы", async ({ page }) => {
  const baseColors = new Set<string>();
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname;
    if (path.includes("/text/blue/") && path.endsWith("baseColor.png")) {
      baseColors.add(decodeURIComponent(path.split("/").pop() ?? ""));
    }
  });

  await page.goto("/lesson-ed4m_car.html");
  const tab = page.getByRole("button", {
    name: "Открыть панель конфигуратора",
  });
  if (await tab.count()) await tab.click();
  await expect(page.getByText("ed431m_door1_3")).toBeVisible({ timeout: 60_000 });

  // Пакет "Синий" выбран по умолчанию (первый в models.json).
  await expect.poll(() => baseColors.size).toBe(15);
  expect(baseColors).toContain("Mat_streakc.029_baseColor.png");
  expect(baseColors).toContain("Mat_streakc.031_baseColor.png");
});
