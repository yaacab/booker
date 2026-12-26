import { expect, test } from "@playwright/test";
import { API_BASE } from "./helpers";

const DRAFT_KEY = "booker.eventStudioMapDraft";
const draft = {
  title: "Синтетическое событие", kind: "Свадьба", city: "Москва",
  date: "2027-02-15", startsAt: "17:00", endsAt: "23:30", guests: 80,
  talentIds: ["existing-artist"], venueId: "existing-venue",
  requirements: ["Звук и свет", "Кейтеринг"], version: 7,
};

for (const kind of ["artists", "venues"] as const) {
  test(`${kind} clear public profile action labels preserve booking anchor and assembly draft`, async ({ page, baseURL }) => {
    const id = kind === "artists" ? "artist-copy-fixture" : "venue-copy-fixture";
    const profilePath = `/${kind}/${id}`;
    let writes = 0;
    await page.route(url => url.protocol === "http:" || url.protocol === "https:", async route => {
      const u = new URL(route.request().url());
      if (u.origin === new URL(baseURL!).origin) return route.continue();
      if (u.origin !== new URL(API_BASE).origin) return route.abort();
      const headers = { "access-control-allow-origin": "*", "access-control-allow-headers": "content-type,authorization,x-booker-org", "access-control-allow-methods": "GET,OPTIONS" };
      if (route.request().method() === "OPTIONS") return route.fulfill({ status: 204, headers });
      if (route.request().method() !== "GET") { writes++; return route.abort(); }
      const reply = (json: unknown) => route.fulfill({ status: 200, headers, json });
      if (u.pathname === profilePath) return reply({
        id, name: kind === "artists" ? "Демо-артист" : "Демо-площадка",
        city: "Москва", category: kind === "artists" ? "dj" : "venue", verified: true,
        facts: { note: "Синтетический профиль" }, tariffs: [], slots: [],
        ...(kind === "venues" ? { capacity: 80, halls: [] } : {}),
      });
      if (u.pathname.endsWith("/reviews")) return reply({ items: [], reputation: { review_count: 0, show_rating: false } });
      if (u.pathname === "/catalog/search") return reply({ items: [], venues: [] });
      return reply({ items: [] });
    });
    // Observe the exact pre-navigation write, not later Studio autosave.
    await page.addInitScript(({ draft, key, profilePath }) => {
      localStorage.setItem(key, JSON.stringify({ draft, savedAt: new Date().toISOString() }));
      const writes: string[] = [];
      (window as unknown as { profileDraftWrites: string[] }).profileDraftWrites = writes;
      const original = Storage.prototype.setItem;
      Storage.prototype.setItem = function(name, value) {
        if (name === key && location.pathname === profilePath) writes.push(value);
        return original.call(this, name, value);
      };
    }, { draft, key: DRAFT_KEY, profilePath });
    await page.goto(profilePath);
    const main = page.locator("main.public-profile-reference");
    const primary = main.getByRole("link", { name: "Перейти к заявке" });
    const assembly = main.getByRole("button", { name: "Добавить в конструктор +" });
    await expect(primary).toHaveAttribute("href", "#profile-booking", { timeout: 10000 });
    await expect(assembly).toBeVisible();
    await expect(main.getByText("Добавить в событие", { exact: false })).toHaveCount(0);
    await expect(main.getByText("Добавить в сборку события", { exact: false })).toHaveCount(0);
    await primary.click();
    await expect(page).toHaveURL(new RegExp(profilePath + "#profile-booking$"));
    await expect(page.locator("#profile-booking")).toBeVisible();
    expect(await page.evaluate(key => JSON.parse(localStorage.getItem(key)!).draft, DRAFT_KEY)).toEqual(draft);
    await assembly.click();
    await expect(page).toHaveURL(/\/assemble(?:[?#].*)?$/);
    const saved = await page.evaluate(() => (window as unknown as { profileDraftWrites: string[] }).profileDraftWrites.map(value => JSON.parse(value).draft));
    expect(saved).toEqual([{ ...draft, ...(kind === "artists" ? { talentIds: [...draft.talentIds, id] } : { venueId: id }), version: 8 }]);
    expect(writes).toBe(0);
  });
}
