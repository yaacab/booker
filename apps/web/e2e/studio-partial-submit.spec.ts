import { expect, test, type Page } from "@playwright/test";
import { API_BASE } from "./helpers";

const DRAFT_KEY = "booker.eventStudioMapDraft";
const SUBMIT_KEY = "booker.eventStudioSubmitKey";
const eventId = "partial-event-fixture";
const warning = "Событие создано. Не удалось подтвердить отправку всех запросов.";
const draft = {
  title: "Синтетическое событие", kind: "Свадьба", city: "Москва",
  date: new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10),
  startsAt: "17:00", endsAt: "23:00", guests: 80,
  talentIds: ["a1", "a2"], venueId: "v1", requirements: ["Звук и свет"], version: 9,
};

async function mockStudio(page: Page) {
  const posts: string[] = [];
  let eventReads = 0;
  await page.route("https://**", (route) => route.abort());
  await page.route(`${API_BASE}/**`, async (route) => {
    const path = new URL(route.request().url()).pathname;
    const method = route.request().method();
    const headers = { "access-control-allow-origin": "*", "access-control-allow-headers": "content-type,authorization,x-booker-org,idempotency-key", "access-control-allow-methods": "GET,POST,OPTIONS" };
    if (method === "OPTIONS") return route.fulfill({ status: 204, headers });
    const reply = (json: unknown, status = 200) => route.fulfill({ status, headers, json });
    if (path === "/health") return reply({ ok: true, event_create_idempotency_v1: true });
    if (path === "/me") return reply({ id: "actor-fixture", email: "fixture@booker.test", organizations: [{ id: "org-fixture", kind: "customer", role: "owner", name: "Fixture" }], active_organization_id: "org-fixture" });
    if (path === "/catalog/search") return reply({ items: draft.talentIds.map((id) => ({ id, name: id, city: "Москва", category: "dj" })), venues: [{ id: "v1", name: "Зал", city: "Москва", category: "venue" }] });
    if (path === "/events" && method === "POST") {
      posts.push("create");
      return reply({ id: eventId, replayed: false, requirements: [{ id: "rq-dj", category_code: "dj" }, { id: "rq-venue", category_code: "venue" }] });
    }
    if (path === `/events/${eventId}/requests` && method === "POST") {
      const id = route.request().postDataJSON().resource_id;
      posts.push(id);
      return id === "a2" ? reply({ detail: "Synthetic unconfirmed request" }, 503) : reply({ id: "request-a1" });
    }
    if (path === `/events/${eventId}` && method === "GET") {
      eventReads++;
      return reply({ id: eventId, title: draft.title, requests: [] });
    }
    return reply({ items: [] });
  });
  return { posts, eventReads: () => eventReads };
}

test("partial event creation is not reported as sent; retry/reload preserves draft and provides existing event link", async ({ page }) => {
  const fixture = await mockStudio(page);
  await page.addInitScript(({ draft, draftKey }) => {
    localStorage.setItem("booker.token", "synthetic-customer");
    localStorage.setItem("booker.org", "org-fixture");
    if (!localStorage.getItem(draftKey)) localStorage.setItem(draftKey, JSON.stringify({ draft, savedAt: new Date().toISOString() }));
  }, { draft, draftKey: DRAFT_KEY });
  await page.goto("/events/new?event_studio_map_v1=1&m04=0#review");
  await expect(page.getByLabel("Название события")).toHaveValue(draft.title, { timeout: 15_000 });
  await page.getByRole("button", { name: "Отправить заявку" }).click();
  await expect(page.getByRole("alert").filter({ hasText: warning })).toBeVisible({ timeout: 15_000 });
  const open = page.getByRole("link", { name: "Открыть событие" });
  await expect(open).toHaveAttribute("href", `/events/${eventId}`);
  await expect(page).toHaveURL(/\/events\/new/);
  expect(fixture.posts).toEqual(["create", "a1", "a2"]);
  expect(fixture.eventReads()).toBe(0);
  expect(await page.evaluate((key) => JSON.parse(localStorage.getItem(key) || "{}").draft, DRAFT_KEY)).toMatchObject(draft);
  expect(await page.evaluate((key) => sessionStorage.getItem(`${key}:result`), SUBMIT_KEY)).toBe(eventId);
  await page.reload();
  await expect(page.getByRole("alert").filter({ hasText: warning })).toBeVisible();
  await expect(open).toHaveAttribute("href", `/events/${eventId}`);
  await expect(page.getByText("Заявка отправлена", { exact: true })).toHaveCount(0);
  expect(fixture.posts).toEqual(["create", "a1", "a2"]);
  expect(fixture.eventReads()).toBe(0);
});

test("legacy cached result without completion proof is unconfirmed in M04", async ({ page }) => {
  const fixture = await mockStudio(page);
  await page.addInitScript(({ draftKey, submitKey, eventId, draft }) => {
    localStorage.setItem("booker.token", "synthetic-customer");
    localStorage.setItem("booker.org", "org-fixture");
    localStorage.setItem(draftKey, JSON.stringify({ draft, savedAt: new Date().toISOString() }));
    sessionStorage.setItem(submitKey, "old-submit-key");
    sessionStorage.setItem(`${submitKey}:result`, eventId);
  }, { draftKey: DRAFT_KEY, submitKey: SUBMIT_KEY, eventId, draft });
  await page.goto("/events/new?event_studio_map_v1=1");
  await expect(page.getByRole("alert").filter({ hasText: warning })).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole("link", { name: "Открыть событие" })).toHaveAttribute("href", `/events/${eventId}`);
  await expect(page.getByText("Заявка уже отправлена", { exact: true })).toHaveCount(0);
  expect(fixture.posts).toEqual([]);
  expect(fixture.eventReads()).toBe(0);
});

test("proven complete cached result reuses the existing event in current V5 without a second POST", async ({ page }) => {
  const fixture = await mockStudio(page);
  await page.addInitScript(({ draftKey, submitKey, eventId, draft }) => {
    localStorage.setItem("booker.token", "synthetic-customer");
    localStorage.setItem("booker.org", "org-fixture");
    localStorage.setItem(draftKey, JSON.stringify({ draft, savedAt: new Date().toISOString() }));
    const key = "completed-submit-key";
    sessionStorage.setItem(submitKey, key);
    sessionStorage.setItem(`${submitKey}:result`, eventId);
    sessionStorage.setItem(`${submitKey}:complete`, JSON.stringify([key, eventId]));
  }, { draftKey: DRAFT_KEY, submitKey: SUBMIT_KEY, eventId, draft });
  await page.goto("/events/new?event_studio_map_v1=1&m04=0#review");
  await expect(page.getByLabel("Название события")).toHaveValue(draft.title, { timeout: 15_000 });
  await expect(page.getByRole("alert").filter({ hasText: warning })).toHaveCount(0);
  await page.getByRole("button", { name: "Отправить заявку" }).click();
  await expect(page).toHaveURL(new RegExp(`/events/${eventId}$`), { timeout: 15_000 });
  expect(fixture.posts).toEqual([]);
  expect(await page.evaluate((key) => sessionStorage.getItem(`${key}:result`), SUBMIT_KEY)).toBe(eventId);
});
