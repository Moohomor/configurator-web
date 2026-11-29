import { expect, test, type Page } from "@playwright/test";

/**
 * Дерево деталей. Урок открывается вне LMS — здесь проверяется только UI
 * дерева, без SCORM-сессии. Модель `truck`: в ней есть группы с мешами-потомками
 * (например `Подвешивание_редуктора1`).
 *
 * Взаимодействие делается одним `page.evaluate`: программный WebGL в headless
 * Chromium блокирует поток отрисовки, и каждый отдельный вызов Playwright
 * стоит десятки секунд. Внутри страницы достаточно пары nextTick-таймеров.
 */
const LESSON = "truck";
const GROUP_NAME = "Подвешивание_редуктора1";

async function openLessonWithTree(page: Page): Promise<void> {
  await page.goto(`/lesson-${LESSON}.html`);
  // Дерево строится только после разбора GLB: ждём именно строки.
  await expect(page.locator(".parts-tree .pt-row").first()).toBeVisible({
    timeout: 90_000,
  });
}

/** Глаз и состояние строки потомков группы до/после показа. */
interface EyeState {
  hidden: boolean;
  eye: string | null;
}

test.describe("дерево деталей", () => {
  test("скрытие группы прячет потомков, глаз «Показать» возвращает меш", async ({
    page,
  }) => {
    await openLessonWithTree(page);

    const { hidden, shown } = await page.evaluate(
      async (groupName): Promise<{ hidden: EyeState[]; shown: EyeState[] }> => {
        const wait = () => new Promise<void>((r) => setTimeout(r, 250));
        const rows = () =>
          [...document.querySelectorAll<HTMLElement>(".pt-row")];
        const group = rows().find(
          (r) => r.querySelector(".pt-name")?.textContent === groupName,
        );
        if (!group) throw new Error(`Группа ${groupName} не найдена`);
        const kids = () =>
          [
            ...(group.parentElement?.querySelector<HTMLElement>(
              ":scope > div[role='group']",
            )?.querySelectorAll<HTMLElement>(".pt-row.mesh") ?? []),
          ];
        const state = (): EyeState[] =>
          kids().map((k) => ({
            hidden: k.classList.contains("hidden"),
            eye: k.querySelector(".pt-eye")?.getAttribute("aria-label") ?? null,
          }));

        group.querySelector<HTMLElement>(".pt-eye")!.click();
        await wait();
        const hidden = state();
        // Глаз потомка, скрытого из-за предка, должен значить «Показать».
        kids()[0]!.querySelector<HTMLElement>(".pt-eye")!.click();
        await wait();
        return { hidden, shown: state() };
      },
      GROUP_NAME,
    );

    expect(hidden.length).toBeGreaterThan(0);
    // Строка невидима, но её глаз больше не должен значить «Скрыть» и уводить в глубь скрытия.
    expect(
      hidden.every((k) => k.hidden && k.eye?.startsWith("Показать")),
    ).toBe(true);
    expect(
      shown.every((k) => !k.hidden && k.eye?.startsWith("Скрыть")),
    ).toBe(true);
  });

  test("после «Скрыть все» показ группы возвращает всё поддерево", async ({
    page,
  }) => {
    await openLessonWithTree(page);

    const { hidden, shown } = await page.evaluate(
      async (groupName): Promise<{ hidden: EyeState[]; shown: EyeState[] }> => {
        const wait = () => new Promise<void>((r) => setTimeout(r, 250));
        const rows = () =>
          [...document.querySelectorAll<HTMLElement>(".pt-row")];
        const group = rows().find(
          (r) => r.querySelector(".pt-name")?.textContent === groupName,
        );
        if (!group) throw new Error(`Группа ${groupName} не найдена`);
        const kids = () =>
          [
            ...(group.parentElement?.querySelector<HTMLElement>(
              ":scope > div[role='group']",
            )?.querySelectorAll<HTMLElement>(".pt-row.mesh") ?? []),
          ];
        const state = (): EyeState[] =>
          kids().map((k) => ({
            hidden: k.classList.contains("hidden"),
            eye: k.querySelector(".pt-eye")?.getAttribute("aria-label") ?? null,
          }));

        const hideAll = [...document.querySelectorAll<HTMLElement>(
          ".sidebar-section button",
        )].find((b) => b.textContent?.trim() === "Скрыть все");
        if (!hideAll) throw new Error("Кнопка «Скрыть все» не найдена");
        hideAll.click();
        await wait();
        const hidden = state();
        group.querySelector<HTMLElement>(".pt-eye")!.click();
        await wait();
        return { hidden, shown: state() };
      },
      GROUP_NAME,
    );

    expect(hidden.length).toBeGreaterThan(0);
    expect(hidden.every((k) => k.hidden)).toBe(true);
    // Мало снять hidden с самой группы: меши-потомки тоже должны стать видимыми.
    expect(shown.every((k) => !k.hidden)).toBe(true);
  });

  test("после свёртывания родителя в дереве остаётся одна точка входа", async ({
    page,
  }) => {
    await openLessonWithTree(page);

    const { before, after } = await page.evaluate(
      async (groupName): Promise<{ before: string[]; after: string[] }> => {
        const wait = () => new Promise<void>((r) => setTimeout(r, 250));
        const rows = () =>
          [...document.querySelectorAll<HTMLElement>(".pt-row")];
        const group = rows().find(
          (r) => r.querySelector(".pt-name")?.textContent === groupName,
        );
        if (!group) throw new Error(`Группа ${groupName} не найдена`);
        const kid = group.parentElement
          ?.querySelector<HTMLElement>(":scope > div[role='group']")
          ?.querySelector<HTMLElement>(".pt-row.mesh");
        if (!kid) throw new Error("У группы нет потомков-мешей");
        const stops = () =>
          rows()
            .filter((r) => r.getAttribute("tabindex") === "0")
            .map((r) => r.querySelector(".pt-name")?.textContent ?? "");

        // В headless фокус от клика может не дойти до строки, ставим его явно
        // и дублируем событие: дерево слушает именно `focus` на .pt-row.
        kid.focus();
        kid.dispatchEvent(new FocusEvent("focus"));
        await wait();
        const before = stops();
        group.querySelector<HTMLElement>(".pt-twisty")!.click();
        await wait();
        return { before, after: stops() };
      },
      GROUP_NAME,
    );

    expect(before).toHaveLength(1);
    expect(before[0]).not.toBe(GROUP_NAME); // фокус был на дочернем меше
    expect(after).toEqual([GROUP_NAME]);
  });
});
