import { expect, test } from "@playwright/test";
import { API_BASE } from "./helpers";

test("client recovery restores public profile title when server metadata is unavailable", async ({ browser, request, baseURL }, info) => {
  test.setTimeout(60_000);
  expect(process.env.BOOKER_RUNTIME_ENV).toBe("test");
  expect(process.env.BOOKER_DATABASE_URL).toMatch(/^sqlite:\/\/\/\/tmp\//);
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
      const page = await context.newPage();
      const pageErrors: string[] = [];
      page.on("pageerror", error => pageErrors.push(error.message));
      await page.route(`${API_BASE}${profile.path}`, async route => {
        profileReads += 1;
        await new Promise<void>(resolve => setTimeout(resolve, 750));
        return route.continue();
      });

      await page.goto(profile.path);
      const main = page.locator("main.public-profile-reference");
      await expect(main.getByRole("status", { name: "Загрузка профиля" })).toBeVisible();
      const robotsWhileLoading = await page.evaluate(() => document.querySelector('meta[name="robots"]')?.getAttribute("content") ?? "");
      expect(robotsWhileLoading).toContain("noindex");
      await page.screenshot({ path: info.outputPath(`${profile.path.split("/")[1]}-metadata-failed-loading.png`) });

      await expect(main.getByRole("heading", { name: new RegExp(profile.name) })).toBeVisible();
      await expect(page).toHaveTitle(profile.title);
      await page.waitForTimeout(250);
      await expect(page).toHaveTitle(profile.title);
      expect(profileReads).toBeGreaterThanOrEqual(1);
      expect(pageErrors).toEqual([]);
      await page.screenshot({ path: info.outputPath(`${profile.path.split("/")[1]}-metadata-failed-recovered.png`) });
    } finally {
      await context.close();
    }
  }
});
