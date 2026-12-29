import { expect, test } from "@playwright/test";
import { API_BASE } from "./helpers";

test("artist and venue titles stay server-owned through client loading, error and retry", async ({ browser, request, baseURL }, info) => {
  test.setTimeout(60_000);
  expect(process.env.BOOKER_RUNTIME_ENV).toBe("test");
  expect(process.env.BOOKER_DATABASE_URL).toMatch(/^sqlite:\/\/\/\/tmp\//);
  expect(new URL(API_BASE).hostname).toBe("127.0.0.1");
  expect(new URL(baseURL!).hostname).toBe("127.0.0.1");

  const catalogResponse = await request.get(`${API_BASE}/catalog/search?city=Москва`);
  expect(catalogResponse.status()).toBe(200);
  const catalog = await catalogResponse.json() as {
    items: { id: string; name: string }[];
    venues: { id: string; name: string }[];
  };
  const profiles = [
    { path: `/artists/${catalog.items.find(item => item.name === "DJ Nova")?.id}`, name: "DJ Nova", title: "DJ Nova · Букер" },
    { path: `/venues/${catalog.venues.find(item => item.name === "Клуб Сигнал")?.id}`, name: "Клуб Сигнал", title: "Клуб Сигнал — площадка · Букер" },
  ];
  expect(profiles.every(profile => !profile.path.endsWith("undefined"))).toBe(true);

  for (const profile of profiles) {
    const context = await browser.newContext({
      baseURL,
      viewport: { width: 390, height: 844 },
      serviceWorkers: "block",
      proxy: { server: "http://127.0.0.1:9", bypass: "127.0.0.1" },
    });
    try {
      let profileReads = 0;
      let unexpectedWrites = 0;
      let profileUnavailable = true;
      const page = await context.newPage();
      const pageErrors: string[] = [];
      page.on("pageerror", error => pageErrors.push(error.message));
      page.on("request", req => {
        const url = new URL(req.url());
        if (url.origin === new URL(API_BASE).origin && req.method() !== "GET" && url.pathname !== "/analytics/events") {
          unexpectedWrites += 1;
        }
      });
      await page.route(`${API_BASE}${profile.path}`, async route => {
        profileReads += 1;
        if (profileUnavailable) {
          return route.fulfill({
            status: 503,
            json: { detail: "Synthetic temporary failure" },
            headers: { "Access-Control-Allow-Origin": new URL(baseURL!).origin },
          });
        }
        await new Promise<void>(resolve => setTimeout(resolve, 500));
        return route.continue();
      });
      await page.goto(profile.path);
      const main = page.locator("main.public-profile-reference");
      await expect(main.getByRole("alert")).toContainText("Временно не удалось загрузить профиль");
      expect.soft(await page.title()).toBe(profile.title);
      const { canonical, robots } = await page.evaluate(() => ({
        canonical: document.querySelector('link[rel="canonical"]')?.getAttribute("href") ?? null,
        robots: document.querySelector('meta[name="robots"]')?.getAttribute("content") ?? null,
      }));
      expect.soft(canonical).toContain(profile.path);
      expect.soft(robots || "index, follow").not.toContain("noindex");
      await page.screenshot({ path: info.outputPath(`${profile.path.split("/")[1]}-error-title.png`) });

      const retry = main.getByRole("button", { name: "Повторить загрузку профиля" });
      profileUnavailable = false;
      const retryRequest = page.waitForRequest(req => new URL(req.url()).pathname === profile.path && req.method() === "GET");
      await retry.click();
      await retryRequest;
      await expect(main.getByRole("status", { name: "Загрузка профиля" })).toBeVisible();
      expect.soft(await page.title()).toBe(profile.title);
      await page.screenshot({ path: info.outputPath(`${profile.path.split("/")[1]}-retry-loading-title.png`) });

      await expect(main.getByRole("heading", { name: new RegExp(profile.name) })).toBeVisible();
      expect.soft(await page.title()).toBe(profile.title);
      await page.waitForTimeout(250);
      expect.soft(await page.title()).toBe(profile.title);
      expect(profileReads).toBeGreaterThanOrEqual(2);
      expect(unexpectedWrites).toBe(0);
      expect(pageErrors).toEqual([]);
      await page.screenshot({ path: info.outputPath(`${profile.path.split("/")[1]}-recovered-title.png`) });
    } finally {
      await context.close();
    }
  }
});
