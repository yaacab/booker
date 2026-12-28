import { expect, test, type Page } from "@playwright/test";
import { DEMO_ACCOUNTS, fetchMe, injectSession, login } from "./helpers";

test.beforeEach(async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.route("**/*", (route) => {
    const url = new URL(route.request().url());
    return ["127.0.0.1", "localhost"].includes(url.hostname) || url.protocol === "data:" ? route.continue() : route.abort();
  });
});
async function activeCell(page: Page, label: string) {
  const nav = page.getByRole("navigation", { name: "Мобильная навигация" });
  const active = nav.getByRole("link", { name: label, exact: true });
  await expect(active).toHaveClass(/\bon\b/);
  const geometry = await nav.evaluate((bar) => {
    const navRect = bar.getBoundingClientRect();
    const cells = [...bar.querySelectorAll<HTMLAnchorElement>("a")];
    const active = cells.find((cell) => cell.classList.contains("on"))!;
    const rect = active.getBoundingClientRect();
    const i = cells.indexOf(active);
    return {
      active: cells.filter((cell) => cell.classList.contains("on")).length,
      leftGap: Math.abs(rect.left - (navRect.left + navRect.width * i / cells.length)),
      rightGap: Math.abs(rect.right - (navRect.left + navRect.width * (i + 1) / cells.length)),
      topGap: Math.abs(rect.top - navRect.top), bottomGap: Math.abs(rect.bottom - navRect.bottom),
      width: rect.width, background: getComputedStyle(active).backgroundColor,
      navBottom: Math.abs(navRect.bottom - innerHeight),
    };
  });
  expect(geometry.active).toBe(1);
  expect(geometry.leftGap).toBeLessThanOrEqual(1.5);
  expect(geometry.rightGap).toBeLessThanOrEqual(1.5);
  expect(geometry.topGap).toBeLessThanOrEqual(1.5);
  expect(geometry.bottomGap).toBeLessThanOrEqual(1.5);
  expect(geometry.background).not.toBe("rgba(0, 0, 0, 0)");
  expect(geometry.navBottom).toBeLessThanOrEqual(1);
  return active;
}

for (const width of [320, 390]) {
  test.describe(`catalog mobile ${width}px`, () => {
    test.use({ viewport: { width, height: 844 } });
    for (const kind of ["artist", "service"]) {
      test(`${kind} controls, legible results and unobstructed scrolling`, async ({ page }, info) => {
        await page.goto(`/search?kind=${kind}`);
        const first = page.locator(".catalog-result").first();
        await expect(first).toBeVisible();
        const fields = page.getByRole("form", { name: "Быстрый поиск" });
        for (const id of ["catalog-search-date", "catalog-search-city", "catalog-search-budget"]) await expect(fields.locator(`#${id}`)).toBeVisible();
        await expect(fields.getByRole("button", { name: "Найти" })).toBeVisible();
        const top = await first.boundingBox();
        const labels = await first.evaluate((card) => {
          const selectors = [".catalog-availability", ".catalog-card-location", ".catalog-card-date, .catalog-card-address"];
          return selectors.map((selector) => card.querySelector(selector)).filter(Boolean)
            .map((el) => parseFloat(getComputedStyle(el!).fontSize));
        });
        await page.screenshot({ path: info.outputPath(`${kind}-start.png`), animations: "disabled" });
        await page.getByRole("button", { name: /Фильтры/ }).click();
        await expect(page.locator(".filter-body")).toHaveClass(/\bopen\b/);
        await page.getByRole("button", { name: /Фильтры/ }).click();
        await first.evaluate((card) => window.scrollTo({ top: card.getBoundingClientRect().top + scrollY, behavior: "instant" }));
        await expect.poll(() => page.evaluate(() => scrollY)).toBeGreaterThan(0);
        const geometry = await page.evaluate(() => {
          const header = document.querySelector<HTMLElement>("header.top")!;
          return { scroll: scrollY, bottom: header.getBoundingClientRect().bottom,
            position: getComputedStyle(header).position, background: getComputedStyle(header).backgroundColor,
            overflow: document.documentElement.scrollWidth > innerWidth };
        });
        await page.screenshot({ path: info.outputPath(`${kind}-scroll.png`), animations: "disabled" });
        console.log(JSON.stringify({ width, kind, firstY: top?.y, labels, ...geometry }));
        expect(top?.y).toBeLessThan(width === 320 ? 675 : 620);
        expect(labels.every((size) => size >= 12)).toBe(true);
        expect(geometry.scroll).toBeGreaterThan(0);
        expect(geometry.bottom).toBeLessThanOrEqual(0);
        expect(geometry.background).toBe("rgba(0, 0, 0, 0)");
        expect(geometry.overflow).toBe(false);
        const tab = await activeCell(page, "Каталог");
        await tab.focus();
        await page.keyboard.press("Tab");
        await expect(page.getByRole("navigation", { name: "Мобильная навигация" }).getByRole("link", { name: "Сделки" })).toBeFocused();
      });
    }
    test("selected navigation cells fill their bounds on venue, deals and profile routes", async ({ page, request }, info) => {
      await page.goto("/search?kind=venue");
      await expect(page.getByRole("heading", { name: "Площадки подключаются" })).toBeVisible();
      await activeCell(page, "Каталог");
      await page.screenshot({ path: info.outputPath("venue.png"), animations: "disabled" });
      const { token } = await login(request, DEMO_ACCOUNTS.customer);
      const me = await fetchMe(request, token);
      const org = me.organizations.find((org) => org.kind === "customer");
      expect(org).toBeDefined();
      await injectSession(page, token, org!.id);
      await page.goto("/cabinet/customer");
      await expect(page.locator("main.cabinet-reference").getByRole("link", { name: "Найти артиста", exact: true })).toBeVisible();
      await activeCell(page, "Сделки");
      await page.screenshot({ path: info.outputPath("deals.png"), animations: "disabled" });
      await page.goto("/profile");
      await expect(page.getByRole("heading", { name: "Мой профиль", exact: true })).toBeVisible();
      await activeCell(page, "Профиль");
      await page.screenshot({ path: info.outputPath("profile.png"), animations: "disabled" });
      await page.goto("/");
      // Live Home retains its approved bespoke composition with the shell nav hidden.
      await expect(page.locator(".bottom-nav a.on")).toHaveText("Главная");
    });
  });
}
