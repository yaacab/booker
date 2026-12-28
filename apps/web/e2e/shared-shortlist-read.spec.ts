import { expect, test, type Page } from "@playwright/test";
import { API_BASE } from "./helpers";

const items = Array.from({ length: 3 }, (_, index) => ({
  target_id: `demo-artist-${index + 1}`, name: `Демо-артист ${index + 1}`,
  city: "Москва", summary: "Музыкальное сопровождение", profile_path: `/artists/demo-artist-${index + 1}`,
  media_url: null,
}));
type Mode = "503" | "network" | "404" | "403" | "ok" | "empty" | "pending";

async function fixture(page: Page, baseURL: string, initial: Mode = "ok") {
  let mode: Mode = initial;
  let writes = 0;
  const paths: string[] = [];
  const publicHeaders: Array<Record<string, string>> = [];
  let release: (() => void) | undefined;
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.addInitScript(() => {
    const caches: { url: string; cache?: RequestCache }[] = [];
    (window as unknown as { shortlistFetches: typeof caches }).shortlistFetches = caches;
    const copied: string[] = [];
    (window as unknown as { shortlistCopied: string[] }).shortlistCopied = copied;
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: {
      writeText: async (text: string) => { copied.push(text); },
    } });
    const original = window.fetch;
    window.fetch = function(input, init) {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.includes("/shared/")) caches.push({ url, cache: init?.cache });
      return original.call(this, input, init);
    };
  });
  await page.route(url => url.protocol === "http:" || url.protocol === "https:", async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin === new URL(baseURL).origin) return route.continue();
    if (url.origin !== new URL(API_BASE).origin) return route.abort();
    const headers = { "access-control-allow-origin": "*", "access-control-allow-headers": "content-type,authorization,x-booker-org", "access-control-allow-methods": "GET,OPTIONS" };
    if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers });
    if (request.method() !== "GET") { writes++; return route.abort(); }
    const reply = (json: unknown, status = 200) => route.fulfill({ status, headers, json });
    if (url.pathname.startsWith("/shared/")) {
      paths.push(url.pathname);
      publicHeaders.push(request.headers());
      const currentMode = mode;
      if (currentMode === "pending") {
        await gate;
        try { return await reply({ title: "Устаревшая подборка", items }); } catch { return; }
      }
      if (currentMode === "network") return route.abort("failed");
      if (currentMode === "404" || currentMode === "403" || currentMode === "503") return reply({ detail: "Синтетическая ошибка" }, Number(currentMode));
      return reply({ title: "Демо · Варианты на вечер", items: currentMode === "empty" ? [] : items });
    }
    if (items.some(item => url.pathname === item.profile_path)) return reply({ media_url: null });
    return reply({ items: [], venues: [] });
  });
  return { setMode: (next: Mode) => { mode = next; }, release: () => release!(), paths, publicHeaders, writes: () => writes };
}

const retryName = "Повторить загрузку подборки";
const transientTitle = "Временно не удалось загрузить подборку";

test("guest shortlist retries only transient reads on the same token; terminal unavailable stays distinct", async ({ page, baseURL }, info) => {
  const f = await fixture(page, baseURL!, "503");
  const main = page.locator("main.shared-collection-reference");
  const retry = main.getByRole("button", { name: retryName });
  for (const mode of ["503", "network"] as const) {
    f.setMode(mode);
    await page.goto("/s/demo-shortlist");
    await expect.soft(main.getByRole("heading", { name: transientTitle })).toBeVisible({ timeout: 4000 });
    await expect.soft(main.getByText(/отозвана или истечь/)).toHaveCount(0);
    await expect.soft(retry).toBeVisible({ timeout: 1000 });
    await page.screenshot({ path: info.outputPath(`${mode}-error.jpg`), type: "jpeg", quality: 90 });
    if (!(await retry.count())) continue;
    const before = f.paths.length;
    f.setMode("ok");
    await retry.click();
    await expect(main.getByRole("heading", { name: "Демо · Варианты на вечер" })).toBeVisible();
    await expect(main.locator(".shared-profile-card")).toHaveCount(3);
    await expect(page).toHaveURL(/\/s\/demo-shortlist$/);
    expect(f.paths.slice(before)).toEqual(["/shared/demo-shortlist"]);
    await main.getByRole("button", { name: "Скопировать ссылку на подборку" }).click();
    await expect(main.getByRole("status").filter({ hasText: "Ссылка скопирована" })).toBeVisible();
    expect(await page.evaluate(() => (window as unknown as { shortlistCopied: string[] }).shortlistCopied)).toEqual([baseURL + "/s/demo-shortlist"]);
    expect(await page.evaluate(() => {
      const reads = (window as unknown as { shortlistFetches: { cache?: string }[] }).shortlistFetches;
      return reads.length >= 2 && reads.every(item => item.cache === "no-store");
    })).toBe(true);
  }
  for (const mode of ["404", "403"] as const) {
    f.setMode(mode);
    await page.goto("/s/demo-shortlist");
    await expect(main.getByRole("heading", { name: "Подборка недоступна" })).toBeVisible();
    await expect(retry).toHaveCount(0);
    await expect(main.getByRole("link", { name: "Найти артистов и площадки" })).toBeVisible();
  }
  f.setMode("empty");
  await page.goto("/s/demo-shortlist");
  await expect(main.getByRole("heading", { name: "Подборка пока пустая" })).toBeVisible();
  expect(f.publicHeaders.every(headers => !headers.authorization && !headers["x-booker-org"])).toBe(true);
  expect(f.writes()).toBe(0);
});

test("a navigation away cancels a pending shortlist read; return does not render stale candidates", async ({ page, baseURL }) => {
  const f = await fixture(page, baseURL!, "pending");
  await page.goto("/s/demo-shortlist");
  await expect.poll(() => f.paths.length).toBe(1);
  const pending = page.waitForEvent("requestfailed", { predicate: request => new URL(request.url()).pathname === "/shared/demo-shortlist", timeout: 7000 }).catch(() => null);
  // A real client-side navigation via existing public header, not a full page reload.
  const brand = page.locator("header.top details[data-brand-menu]");
  await brand.locator("summary").click();
  await brand.getByRole("link", { name: "Главная", exact: true }).click();
  await expect(page).toHaveURL(/\/$/);
  const cancelled = await pending;
  expect.soft(cancelled).not.toBeNull();
  f.setMode("ok");
  f.release();
  await page.goBack();
  await expect(page.getByRole("heading", { name: "Демо · Варианты на вечер" })).toBeVisible({ timeout: 15000 });
  await expect(page.getByText("Устаревшая подборка")).toHaveCount(0);
  expect(f.writes()).toBe(0);
});

for (const [width, height] of [[320, 720], [390, 844], [430, 932], [1440, 900]]) {
  test(`shared shortlist legibility and links at ${width}px`, async ({ page, baseURL }, info) => {
    const f = await fixture(page, baseURL!);
    await page.setViewportSize({ width, height });
    await page.goto("/s/demo-shortlist");
    const main = page.locator("main.shared-collection-reference");
    await expect(main.locator(".shared-profile-card")).toHaveCount(3);
    const content = main.locator(".shared-profile-content").first();
    const title = content.getByRole("link", { name: items[0].name });
    const action = content.getByRole("link", { name: "Открыть профиль" });
    await expect(title).toHaveAttribute("href", items[0].profile_path);
    await expect(action).toHaveAttribute("href", items[0].profile_path);
    await expect(main.getByRole("button", { name: "Добавить в избранное" })).toHaveCount(3);
    await expect(main.getByRole("textbox", { name: "Ссылка на подборку" })).toHaveValue(baseURL + "/s/demo-shortlist");
    await expect(main.getByRole("button", { name: "Скопировать ссылку на подборку" })).toBeEnabled();
    const contrast = await content.evaluate(element => {
      const colors = (value: string) => Array.from(value.matchAll(/rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,\s/]+([\d.]+))?\s*\)/g), match => [Number(match[1]), Number(match[2]), Number(match[3]), match[4] === undefined ? 1 : Number(match[4])]);
      const lum = (rgb: number[]) => rgb.slice(0, 3).map(v => v / 255).map(v => v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4).reduce((sum, v, i) => sum + v * [.2126, .7152, .0722][i], 0);
      const composite = (rgb: number[], background: number) => rgb.slice(0, 3).map(v => v * rgb[3] + background * (1 - rgb[3]));
      const style = getComputedStyle(element);
      const stops = colors(style.backgroundImage);
      if (!stops.length) stops.push(...colors(style.backgroundColor));
      const all = [...element.querySelectorAll("a")].map(link => {
        const text = colors(getComputedStyle(link).color)[0];
        const ratios = stops.flatMap(stop => [0, 255].map(bg => {
          const first = lum(text), second = lum(composite(stop, bg));
          return (Math.max(first, second) + .05) / (Math.min(first, second) + .05);
        }));
        return { name: link.textContent, css: getComputedStyle(link).color, minimum: Math.min(...ratios) };
      });
      return { background: style.backgroundImage, all };
    });
    console.log(JSON.stringify({ width, contrast }));
    for (const item of contrast.all) expect.soft(item.minimum, item.name || "card link").toBeGreaterThanOrEqual(4.5);
    expect.soft(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);

    // Scroll enough for the transparent header to leave the mobile viewport,
    // preserving the existing no-plate design without covering the card link.
    const top = await content.evaluate(el => el.getBoundingClientRect().top + scrollY);
    await page.evaluate(distance => window.scrollTo({ top: distance - 18, behavior: "instant" }), top);
    await page.waitForTimeout(150);
    if (width < 768) {
      const header = page.locator("header.top");
      expect.soft(await header.evaluate(el => el.getBoundingClientRect().bottom)).toBeLessThanOrEqual(0);
      await expect(header).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    }
    await title.focus();
    await expect(title).toBeFocused();
    await title.click({ trial: true });
    await action.click({ trial: true });
    await page.screenshot({ path: info.outputPath(`shortlist-${width}.jpg`), type: "jpeg", quality: 90 });
    expect(f.writes()).toBe(0);
  });
}
