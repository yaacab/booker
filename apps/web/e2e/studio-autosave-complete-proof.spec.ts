import { expect, test } from "@playwright/test";
import { API_BASE } from "./helpers";

const DRAFT_KEY = "booker.eventStudioMapDraft";
const eventId = "fast-complete-fixture";
const draft = {
  title: "Событие до правки", kind: "Свадьба", city: "Москва",
  date: new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10),
  startsAt: "17:00", endsAt: "23:00", guests: 80,
  talentIds: [], requirements: ["Звук и свет"], version: 9,
};

test("completed submit cannot be resurrected by pending autosave before a slow navigation", async ({ page }) => {
  let creates = 0;
  let routeHeld = false;
  let releaseNavigation!: () => void;
  const gate = new Promise<void>((resolve) => { releaseNavigation = resolve; });
  await page.route("https://**", (route) => route.abort());
  await page.route(`${API_BASE}/**`, async (route) => {
    const path = new URL(route.request().url()).pathname;
    const method = route.request().method();
    const headers = { "access-control-allow-origin": "*", "access-control-allow-headers": "content-type,authorization,x-booker-org,idempotency-key", "access-control-allow-methods": "GET,POST,OPTIONS" };
    if (method === "OPTIONS") return route.fulfill({ status: 204, headers });
    const reply = (json: unknown, status = 200) => route.fulfill({ status, headers, json });
    if (path === "/health") return reply({ ok: true, event_create_idempotency_v1: true });
    if (path === "/me") return reply({ id: "actor", email: "fixture@booker.test", organizations: [{ id: "org-fixture", kind: "customer", role: "owner", name: "Fixture" }], active_organization_id: "org-fixture" });
    if (path === "/catalog/search") return reply({ items: [], venues: [] });
    if (path === "/events" && method === "POST") {
      creates++;
      return reply({ id: eventId, replayed: false, requirements: [] });
    }
    if (path === `/events/${eventId}` && method === "GET") return reply({ id: eventId, title: "Событие после правки", requests: [] });
    return reply({ items: [] });
  });
  await page.route(`**/events/${eventId}*`, async (route) => {
    if (new URL(route.request().url()).origin === new URL(API_BASE).origin) return route.fallback();
    routeHeld = true;
    await gate;
    await route.continue();
  });
  await page.addInitScript(({ draft, key }) => {
    localStorage.setItem("booker.token", "synthetic-customer");
    localStorage.setItem("booker.org", "org-fixture");
    if (!sessionStorage.getItem("proof-initialized")) {
      localStorage.setItem(key, JSON.stringify({ draft, savedAt: new Date().toISOString() }));
      sessionStorage.setItem("proof-initialized", "1");
    }
    const writes: { kind: string; time: number; title?: string }[] = [];
    (window as Window & { draftWrites?: typeof writes }).draftWrites = writes;
    const set = Storage.prototype.setItem;
    const remove = Storage.prototype.removeItem;
    Storage.prototype.setItem = function(k, v) {
      if (this === localStorage && k === key) writes.push({ kind: "set", time: performance.now(), title: JSON.parse(v).draft.title });
      return set.call(this, k, v);
    };
    Storage.prototype.removeItem = function(k) {
      if (this === localStorage && k === key) writes.push({ kind: "remove", time: performance.now() });
      return remove.call(this, k);
    };
  }, { draft, key: DRAFT_KEY });
  try {
    await page.goto("/events/new?event_studio_map_v1=1&m04=0#review");
    const title = page.getByLabel("Название события");
    const send = page.getByRole("button", { name: "Отправить заявку" });
    await expect(title).toHaveValue(draft.title, { timeout: 15_000 });
    await expect(send).toBeEnabled();
    await expect(page.getByText("Черновик на устройстве", { exact: true })).toBeVisible();
    await title.fill("Событие после правки");
    await send.click();
    const getWrites = () => page.evaluate(() => (window as Window & { draftWrites?: { kind: string; time: number; title?: string }[] }).draftWrites || []);
    await expect.poll(() => creates).toBe(1);
    await expect.poll(() => routeHeld).toBe(true);
    await expect.poll(async () => (await getWrites()).some((x) => x.kind === "remove")).toBe(true);
    // Deliberately retain the outgoing studio for longer than its actual 750ms debounce.
    await page.waitForTimeout(1200);
    const writes = await getWrites();
    const removedAt = writes.findIndex((x) => x.kind === "remove");
    const afterRemove = writes.slice(removedAt + 1);
    const storedBeforeNavigation = await page.evaluate((key) => localStorage.getItem(key), DRAFT_KEY);
    releaseNavigation();
    await expect(page).toHaveURL(new RegExp(`/events/${eventId}$`));
    const storedAfterNavigation = await page.evaluate((key) => localStorage.getItem(key), DRAFT_KEY);
    await page.goto("/events/new?event_studio_map_v1=1&m04=0#review");
    const returnedTitle = await page.getByLabel("Название события").inputValue();
    console.log(JSON.stringify({ writes, afterRemove, storedBeforeNavigation, storedAfterNavigation, returnedTitle, creates }));
    expect(afterRemove).toEqual([]);
    expect(storedBeforeNavigation).toBeNull();
    expect(storedAfterNavigation).toBeNull();
    expect(returnedTitle).toBe("");
    expect(creates).toBe(1);
  } finally {
    releaseNavigation();
  }
});

test("unconfirmed request delivery keeps the latest edited draft durable", async ({ page }) => {
  const partialDraft = { ...draft, talentIds: ["a1"] };
  let creates = 0;
  let requests = 0;
  await page.route("https://**", (route) => route.abort());
  await page.route(`${API_BASE}/**`, async (route) => {
    const path = new URL(route.request().url()).pathname;
    const method = route.request().method();
    const headers = { "access-control-allow-origin": "*", "access-control-allow-headers": "content-type,authorization,x-booker-org,idempotency-key", "access-control-allow-methods": "GET,POST,OPTIONS" };
    if (method === "OPTIONS") return route.fulfill({ status: 204, headers });
    const reply = (json: unknown, status = 200) => route.fulfill({ status, headers, json });
    if (path === "/health") return reply({ ok: true, event_create_idempotency_v1: true });
    if (path === "/me") return reply({ id: "actor", email: "fixture@booker.test", organizations: [{ id: "org-fixture", kind: "customer", role: "owner", name: "Fixture" }], active_organization_id: "org-fixture" });
    if (path === "/catalog/search") return reply({ items: [{ id: "a1", name: "DJ", city: "Москва", category: "dj" }], venues: [] });
    if (path === "/events" && method === "POST") {
      creates++;
      return reply({ id: eventId, replayed: false, requirements: [{ id: "requirement-fixture", category_code: "dj" }] });
    }
    if (path === `/events/${eventId}/requests` && method === "POST") {
      requests++;
      return reply({ detail: "Synthetic unconfirmed" }, 503);
    }
    return reply({ items: [] });
  });
  await page.addInitScript(({ draft, key }) => {
    localStorage.setItem("booker.token", "synthetic-customer");
    localStorage.setItem("booker.org", "org-fixture");
    if (!sessionStorage.getItem("proof-initialized")) {
      localStorage.setItem(key, JSON.stringify({ draft, savedAt: new Date().toISOString() }));
      sessionStorage.setItem("proof-initialized", "1");
    }
  }, { draft: partialDraft, key: DRAFT_KEY });
  await page.goto("/events/new?event_studio_map_v1=1&m04=0#review");
  const title = page.getByLabel("Название события");
  const send = page.getByRole("button", { name: "Отправить заявку" });
  await expect(title).toHaveValue(draft.title, { timeout: 15_000 });
  await expect(send).toBeEnabled();
  await title.fill("Неопределённая отправка после правки");
  await send.click();
  await expect(page.getByRole("alert").filter({ hasText: "Событие создано. Не удалось подтвердить отправку всех запросов." })).toBeVisible();
  await page.waitForTimeout(1000);
  const saved = () => page.evaluate((key) => JSON.parse(localStorage.getItem(key) || "{}").draft, DRAFT_KEY);
  expect(await saved()).toMatchObject({ ...partialDraft, title: "Неопределённая отправка после правки", version: 10 });
  await page.reload();
  await expect(page.getByRole("link", { name: "Открыть событие" })).toBeVisible();
  expect(await saved()).toMatchObject({ ...partialDraft, title: "Неопределённая отправка после правки", version: 10 });
  expect(creates).toBe(1);
  expect(requests).toBe(1);
});
