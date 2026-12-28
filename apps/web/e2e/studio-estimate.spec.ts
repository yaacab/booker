import { expect, test } from "@playwright/test";
import { API_BASE } from "./helpers";

test("V5 shows starting tariffs and explicitly counts unknown selected positions", async ({ browser, baseURL }, info) => {
  expect(process.env.BOOKER_RUNTIME_ENV).toBe("test");
  const ctx = await browser.newContext({ baseURL, viewport: { width: 390, height: 844 }, reducedMotion: "reduce",
    serviceWorkers: "block", proxy: { server: "http://127.0.0.1:9", bypass: "127.0.0.1" } });
  try {
    let writes = 0;
    await ctx.route("https://**", route => route.abort());
    await ctx.route(`${API_BASE}/**`, async route => {
      const url = new URL(route.request().url()), method = route.request().method();
      if (method !== "GET" && method !== "OPTIONS") { writes++; return route.abort(); }
      const body = url.pathname === "/catalog/search" ? {
        items: [{ id: "artist-priced", name: "DJ", category: "dj", city: "Москва", tariffs: [{ honorarium_rub: 60000 }] }],
        venues: [{ id: "venue-unknown", name: "Зал", city: "Москва", category: "venue", matching_halls: [] }],
      } : {};
      await route.fulfill({ status: method === "OPTIONS" ? 204 : 200,
        headers: { "access-control-allow-origin": "*", "access-control-allow-headers": "content-type,authorization,x-booker-org" },
        body: method === "OPTIONS" ? undefined : JSON.stringify(body) });
    });
    const page = await ctx.newPage();
    await page.goto("/robots.txt");
    await page.evaluate(() => {
      const day = new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10);
      localStorage.setItem("booker.eventStudioMapDraft", JSON.stringify({ savedAt: new Date().toISOString(),
        draft: { title: "Тест сметы", kind: "Свадьба", city: "Москва", date: day, startsAt: "17:00", endsAt: "23:00",
          guests: 80, talentIds: ["artist-priced", "artist-missing"], venueId: "venue-unknown", requirements: [], version: 3,
          assemblyV5: { format: "wedding", dateISO: day, time: "17:00", city: "Москва", guests: 80, artists: ["artist-priced", "artist-missing"], venue: "venue-unknown", budget: 50000, rider: null } } }));
    });
    await page.goto("/events/new?event_studio_map_v1=1&m04=0#budget");
    const panel = page.locator(".jr-budget");
    await expect(panel).toBeVisible();
    await expect(panel.locator(".jr-bl.is-total")).toContainText(/от\s+60[\s\u00a0]000/);
    await expect(panel.locator(".jr-bl.is-total")).toContainText("Тарифы «от»: 1; по запросу: 2");
    await expect(panel.locator(".jr-bl.is-muted")).toContainText("Уточняется");
    await expect(panel.getByLabel("Указать свой бюджет")).toHaveValue("50000");
    await expect(panel.getByText(/Ориентир выше бюджета/)).toHaveCount(0);
    await page.screenshot({path: info.outputPath("mobile-estimate.png"), fullPage: true});
    await page.setViewportSize({width: 1440, height: 900});
    await page.screenshot({path: info.outputPath("desktop-estimate.png"), fullPage: true});
    await page.goto("/events/new?event_studio_map_v1=1&m04=0#review");
    await expect(page.locator(".jr-rev-est")).toContainText(/от\s+60[\s\u00a0]000/);
    await expect(page.locator(".jr-rev-est")).toContainText("Тарифы «от»: 1; по запросу: 2");
    expect(writes).toBe(0);
  } finally { await ctx.close(); }
});
