import { expect, test } from "@playwright/test";
import { API_BASE } from "./helpers";

const KEY = "booker.eventStudioMapDraft";
const venue = "hall-preference-venue";
const halls = [
  { id: "small-hall", name: "Зал", capacity: 20 },
  { id: "large-hall", name: "Зал", capacity: 120 },
];

test.beforeEach(async ({ page, context }) => {
  await context.route("https://**", (route) => route.abort());
  await context.route(`${API_BASE}/**`, async (route) => {
    const url = new URL(route.request().url());
    const method = route.request().method();
    if (method === "POST" && url.pathname.startsWith("/events")) throw new Error("Unexpected event submission");
    const body = url.pathname === `/venues/${venue}`
      ? { id: venue, name: "Тестовое пространство", halls }
      : url.pathname === "/catalog/search"
        ? { items: [], venues: [{ id: venue, name: "Тестовое пространство", city: "Москва", matching_halls: halls }] }
        : { items: [], venues: [] };
    await route.fulfill({
      status: method === "OPTIONS" ? 204 : 200,
      headers: { "access-control-allow-origin": "*", "access-control-allow-headers": "content-type,authorization,x-booker-org" },
      body: method === "OPTIONS" ? undefined : JSON.stringify(body),
    });
  });
  await page.goto("/robots.txt");
});

async function seedDraft(page: import("@playwright/test").Page, legacy = false) {
  await page.evaluate(({ key, venue, legacy }) => localStorage.setItem(key, JSON.stringify({
    savedAt: new Date().toISOString(),
    draft: {
      title: "Тестовое событие", kind: "Свадьба", city: "Москва",
      date: new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10),
      startsAt: "17:00", endsAt: "23:30", guests: 80, talentIds: [], requirements: ["Звук"], version: 4,
      ...(legacy ? { venueId: venue, assemblyV5: {
        format: "wedding", guests: 80, venue, hall: "Зал", artists: [], budget: null, rider: null,
      }} : {}),
    },
  })), { key: KEY, venue, legacy });
}

test("deep-link hall identity survives saving/reload and does not use the other same-name hall capacity", async ({ page }) => {
  await seedDraft(page);
  await page.goto(`/events/new?event_studio_map_v1=1&venue=${venue}&hall=large-hall`);
  await expect(page.locator("#m4")).toBeVisible({ timeout: 15_000 });
  await expect.poll(() => page.evaluate(key => JSON.parse(localStorage.getItem(key) || "{}").draft?.assemblyV5, KEY)).toMatchObject({ venue, hall: "Зал", hallId: "large-hall" });
  await expect(page.locator(".m4-core-warn")).toHaveCount(0);
  await page.reload();
  await expect(page.locator("#m4")).toBeVisible();
  await expect.poll(() => page.evaluate(key => JSON.parse(localStorage.getItem(key) || "{}").draft?.assemblyV5, KEY)).toMatchObject({ hallId: "large-hall" });
  await expect(page.locator(".m4-core-warn")).toHaveCount(0);
});

test("legacy name-only hall is not guessed from duplicate names", async ({ page }) => {
  await seedDraft(page, true);
  await page.goto("/events/new?event_studio_map_v1=1");
  await expect(page.locator("#m4")).toBeVisible({ timeout: 15_000 });
  await expect(page.locator(".m4-core-warn")).toContainText("выберите зал заново");
  await expect(page.locator(".m4-core-warn")).not.toContainText("зал на 20");
  await page.getByRole("navigation", { name: "Части события" }).getByRole("button", { name: /Площадка/ }).click();
  await page.getByRole("option", { name: /Тестовое пространство/ }).click();
  const large = page.getByRole("button", { name: "Зал · 120" });
  await large.click();
  await expect(large).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("button", { name: "Выбрать зал «Зал»" }).click();
  await expect.poll(() => page.evaluate(key => JSON.parse(localStorage.getItem(key) || "{}").draft?.assemblyV5, KEY)).toMatchObject({ venue, hall: "Зал", hallId: "large-hall" });
  await expect(page.locator(".m4-core-warn")).toHaveCount(0);
  await page.getByRole("navigation", { name: "Части события" }).getByRole("button", { name: /Площадка/ }).click();
  await page.getByRole("option", { name: /Подобрать позже/ }).click();
  await expect.poll(() => page.evaluate(key => JSON.parse(localStorage.getItem(key) || "{}").draft?.assemblyV5, KEY)).toMatchObject({ venue: null, hall: null, hallId: null, guests: 80 });
});
