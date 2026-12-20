import { test, expect } from "@playwright/test";

const TITLE = "Вагон с анимацией открытия дверей";

test("вагон доступен в каталоге, детали и анимация дверей работают", async ({ page }) => {
  await page.goto("/index.html");
  await page.getByRole("tab", { name: "Вагоны метро" }).click();
  const card = page.getByRole("link", { name: `Открыть урок «${TITLE}»` });
  await expect(card).toBeVisible();
  await expect.poll(() => card.locator("img").evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);
  await card.click();
  await expect(page.locator(".lesson-title")).toHaveText(TITLE);

  const controls = page.locator(".animation-controls");
  await expect(controls).toBeVisible({ timeout: 90_000 });
  const door = page.locator('.pt-row.mesh[title^="EXTERNAL_DOOR"]').first();
  await expect(door).toBeVisible();
  await door.click();
  await expect(page.locator(".part-meta .meta-value")).not.toHaveText("");
  const material = page.locator(".part-material select");
  await expect(material).toHaveValue("original");
  await material.selectOption("polished");
  await expect(material).toHaveValue("polished");
  await material.selectOption("original");

  await page.getByRole("button", { name: "Развернуть плашку анимации" }).click();
  const progress = page.locator(".progress-bar");
  await expect(progress).toHaveAttribute("aria-valuemax", "4");
  await page.getByRole("button", { name: "Воспроизвести" }).click();
  await expect.poll(async () => Number(await progress.getAttribute("aria-valuenow")), {
    timeout: 30_000,
  }).toBeGreaterThan(0.2);
  await page.getByRole("button", { name: "Пауза" }).click();
  await expect(page.getByRole("button", { name: "Воспроизвести" })).toBeVisible();

  // В середине 4-секундного клипа двери открыты; перемотка работает и на паузе.
  await progress.fill("2");
  await expect(progress).toHaveAttribute("aria-valuenow", "2");
});
