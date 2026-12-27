import { expect, test } from "@playwright/test";
import { API_BASE } from "./helpers";

test("artist profile shows organization deal count truthfully, including absent data", async ({ browser, baseURL }, info) => {
  test.setTimeout(60_000);
  expect(new URL(API_BASE).hostname).toBe("127.0.0.1");
  expect(new URL(baseURL!).hostname).toBe("127.0.0.1");
  const id = "artist-facts-fixture";
  const profilePath = `/artists/${id}`;
  const context = await browser.newContext({ baseURL, serviceWorkers: "block", proxy: { server: "http://127.0.0.1:9", bypass: "127.0.0.1" } });
  try {
    let facts: Record<string, unknown> = {};
    let writes = 0;
    await context.route(url => url.protocol === "http:" || url.protocol === "https:", async route => {
      const url = new URL(route.request().url());
      if (url.origin === new URL(baseURL!).origin) return route.continue();
      if (url.origin !== new URL(API_BASE).origin) return route.abort();
      const headers = { "access-control-allow-origin": new URL(baseURL!).origin, "access-control-allow-headers": "content-type,authorization,x-booker-org", "access-control-allow-methods": "GET,OPTIONS" };
      if (route.request().method() === "OPTIONS") return route.fulfill({ status: 204, headers });
      if (route.request().method() !== "GET") { writes++; return route.abort(); }
      const reply = (json: unknown) => route.fulfill({ status: 200, headers, json });
      if (url.pathname === profilePath) return reply({
        id, name: "Демо-артист", city: "Москва", category: "dj", verified: true,
        facts: { note: "Синтетический профиль", reviews: 0, response: "в пилоте обычно за пару часов", ...facts },
        slots: [], tariffs: [],
      });
      if (url.pathname.endsWith("/reviews")) return reply({ items: [], reputation: { review_count: 0, show_rating: false } });
      return reply({ items: [] });
    });
    const page = await context.newPage();
    const errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    const main = page.locator("main.artist-profile-reference");
    const strip = main.locator(".profile-facts-strip");
    const dealFact = strip.locator("div").first();
    for (const width of [320, 390, 1440]) {
      await page.setViewportSize({ width, height: width === 320 ? 568 : width === 390 ? 844 : 900 });
      for (const [label, input, expected] of [
        ["positive", { deals: 12 }, "12"],
        ["zero", { deals: 0 }, "0"],
        ["missing", {}, "Нет данных"],
        ["null", { deals: null }, "Нет данных"],
        ["wrong-type", { deals: "0" }, "Нет данных"],
      ] as const) {
        facts = input;
        await page.goto(profilePath);
        await expect(main.getByRole("heading", { name: "Демо-артист" })).toBeVisible();
        await expect.soft(dealFact.locator("dt")).toHaveText("Сделок организации на платформе", { timeout: 600 });
        await expect.soft(dealFact.locator("dd")).toHaveText(expected, { timeout: 600 });
        await expect.soft(strip.locator(".profile-fact-response dt")).toHaveText("Ориентир ответа", { timeout: 600 });
        await expect(strip.locator(".profile-fact-response dd")).toHaveText("в пилоте обычно за пару часов");
        await expect(main.getByRole("link", { name: "Перейти к заявке" })).toHaveAttribute("href", "#profile-booking");
        await expect(main.getByRole("link", { name: "Поделиться" })).toHaveAttribute("href", `${profilePath}/share`);
        const measure = await strip.evaluate(el => ({
          viewport: document.documentElement.clientWidth,
          pageWidth: document.documentElement.scrollWidth,
          stripWidth: el.clientWidth,
          stripScrollWidth: el.scrollWidth,
          firstWidth: el.firstElementChild!.clientWidth,
          firstScrollWidth: el.firstElementChild!.scrollWidth,
        }));
        console.log(JSON.stringify({ width, label, ...measure }));
        expect.soft(measure.pageWidth).toBeLessThanOrEqual(measure.viewport + 1);
        expect.soft(measure.stripScrollWidth).toBeLessThanOrEqual(measure.stripWidth + 1);
        expect.soft(measure.firstScrollWidth).toBeLessThanOrEqual(measure.firstWidth + 1);
        if (label === "positive" || label === "missing") {
          await strip.scrollIntoViewIfNeeded();
          await page.screenshot({ path: info.outputPath(`${width}-${label}.png`) });
        }
      }
    }
    expect(writes).toBe(0);
    expect(errors).toEqual([]);
  } finally { await context.close(); }
});
