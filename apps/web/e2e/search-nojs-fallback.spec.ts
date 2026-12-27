import { expect, test } from "@playwright/test";
import { API_BASE } from "./helpers";

const message = "Для интерактивного каталога включите JavaScript.";

for (const [width, height] of [[320, 720], [768, 844]] as const) {
  test(`no-JS Home link returns an honest search fallback at ${width}px`, async ({ browser, baseURL }, info) => {
    expect(process.env.BOOKER_RUNTIME_ENV).toBe("test");
    const api = new URL(API_BASE), web = new URL(baseURL!);
    expect(api.hostname).toBe("127.0.0.1"); expect(web.hostname).toBe("127.0.0.1");
    const context = await browser.newContext({ baseURL, viewport: { width, height }, javaScriptEnabled: false,
      serviceWorkers: "block", proxy: { server: "http://127.0.0.1:9", bypass: "127.0.0.1" } });
    try {
      let writes = 0;
      await context.route(url => url.protocol === "http:" || url.protocol === "https:", route => {
        const req = route.request(), url = new URL(req.url());
        if (![api.origin, web.origin].includes(url.origin)) return route.abort();
        if (!["GET", "HEAD", "OPTIONS"].includes(req.method())) { writes++; return route.abort(); }
        return route.continue();
      });
      const page = await context.newPage();
      await page.goto("/");
      const home = page.locator(".bk-live-fallback");
      const open = home.getByRole("link", { name: "Открыть каталог", exact: true });
      await expect(open).toBeVisible();
      if (width === 320) { await open.focus(); await open.press("Enter"); } else await open.click();
      await expect(page).toHaveURL(url => url.pathname === "/search");
      const fallback = page.getByRole("main", { name: "Каталог без JavaScript" });
      await expect(fallback.getByText(message, { exact: true })).toBeVisible();
      await expect(page.getByRole("status").filter({ hasText: "Загружаем страницу" })).toBeHidden();
      await expect(page.locator(".loading-cards")).toBeHidden();
      const back = fallback.getByRole("link", { name: "Вернуться на главную", exact: true });
      await expect(back).toHaveAttribute("href", "/");
      expect(await back.evaluate(el => {
        const r = el.getBoundingClientRect(), hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
        return hit === el || el.contains(hit);
      })).toBe(true);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
      await page.screenshot({ path: info.outputPath("nojs-fallback.png") });
      if (width === 320) { await back.focus(); await back.press("Enter"); } else await back.click();
      await expect(page).toHaveURL(url => url.pathname === "/");
      await expect(home.getByRole("heading", { name: "Букер", exact: true })).toBeVisible();
      expect(writes).toBe(0);
    } finally { await context.close(); }
  });
}

test("ordinary JavaScript catalog remains available without the no-JS fallback", async ({ page, baseURL }) => {
  const api = new URL(API_BASE), web = new URL(baseURL!);
  expect(api.hostname).toBe("127.0.0.1"); expect(web.hostname).toBe("127.0.0.1");
  await page.route(url => url.protocol === "http:" || url.protocol === "https:", route => {
    const req = route.request(), url = new URL(req.url());
    return [api.origin, web.origin].includes(url.origin) && ["GET", "HEAD", "OPTIONS"].includes(req.method())
      ? route.continue() : route.abort();
  });
  await page.goto("/search?kind=artist&city=Москва");
  await expect(page.locator(".catalog-reference h1")).toBeVisible();
  await expect(page.locator(".catalog-result--artist").first()).toBeVisible();
  await expect(page.getByRole("main", { name: "Каталог без JavaScript" })).toHaveCount(0);
  await expect(page.getByRole("status").filter({ hasText: "Загружаем страницу" })).toHaveCount(0);
});
