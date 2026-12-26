import { expect, test } from "@playwright/test";
import { API_BASE } from "./helpers";

const KEY = "booker.eventStudioMapDraft";
const SUBMIT_KEY = "booker.eventStudioSubmitKey";

test("stale cross-tab draft cannot replace newer event data in memory or storage", async ({ page, context }) => {
  await context.route(`${API_BASE}/**`, (route) => route.fulfill({
    status: route.request().method() === "OPTIONS" ? 204 : 200,
    headers: { "access-control-allow-origin": "*", "access-control-allow-headers": "content-type,authorization,x-booker-org" },
    body: JSON.stringify({ items: [], venues: [] }),
  }));
  await context.route("https://**", (route) => route.abort());
  const dateInDays = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
  const latest = {
    title: "Новый план события", kind: "Свадьба", city: "Москва",
    date: dateInDays(81), startsAt: "17:30", endsAt: "23:00", guests: 123,
    talentIds: ["new-artist-fixture"], requirements: ["Звук и свет"], version: 9,
  };
  const stale = {
    title: "Устаревший план", kind: "Корпоратив", city: "Казань",
    date: dateInDays(80), startsAt: "12:00", endsAt: "16:00", guests: 25,
    talentIds: [], requirements: ["Кейтеринг"], version: 8,
  };
  const writer = await context.newPage();
  await writer.goto("/robots.txt");
  await writer.evaluate(({ key, draft }) => localStorage.setItem(key, JSON.stringify({ draft, savedAt: new Date().toISOString() })), { key: KEY, draft: latest });
  await page.goto("/events/new?event_studio_map_v1=1&m04=0#review");
  const title = page.getByLabel("Название события");
  await expect(title).toHaveValue(latest.title, { timeout: 15_000 });
  await expect(page.getByText("Черновик на устройстве", { exact: true })).toBeVisible();
  const submitKey = await page.evaluate((key) => sessionStorage.getItem(key), SUBMIT_KEY);
  expect(submitKey).toBeTruthy();
  await writer.evaluate(({ key, draft }) => localStorage.setItem(key, JSON.stringify({ draft, savedAt: new Date().toISOString() })), { key: KEY, draft: stale });
  await expect.poll(() => page.evaluate((key) => JSON.parse(localStorage.getItem(key) || "{}").draft, KEY)).toMatchObject(latest);
  await expect(title).toHaveValue(latest.title);
  await page.reload();
  await expect(title).toHaveValue(latest.title);
  await expect.poll(() => page.evaluate((key) => JSON.parse(localStorage.getItem(key) || "{}").draft, KEY)).toMatchObject(latest);
  expect(await page.evaluate((key) => sessionStorage.getItem(key), SUBMIT_KEY)).toBe(submitKey);
  const equal = { ...latest, title: "Другой план той же версии" };
  await page.evaluate((key) => {
    const listener = (event: StorageEvent) => {
      if (event.key !== key || !event.newValue?.includes("Другой план той же версии")) return;
      window.removeEventListener("storage", listener);
      document.documentElement.dataset.equalDraftSeen = "true";
    };
    window.addEventListener("storage", listener);
  }, KEY);
  await writer.evaluate(({ key, draft }) => localStorage.setItem(key, JSON.stringify({ draft, savedAt: new Date().toISOString() })), { key: KEY, draft: equal });
  await expect(page.locator("html")).toHaveAttribute("data-equal-draft-seen", "true");
  await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  await expect(title).toHaveValue(latest.title);
  const newer = { ...latest, title: "Ещё более новый план", guests: 150, version: 10 };
  await writer.evaluate(({ key, draft }) => localStorage.setItem(key, JSON.stringify({ draft, savedAt: new Date().toISOString() })), { key: KEY, draft: newer });
  await expect(title).toHaveValue(newer.title);
  await expect.poll(() => page.evaluate((key) => JSON.parse(localStorage.getItem(key) || "{}").draft, KEY)).toMatchObject(newer);
  await writer.close();
});
