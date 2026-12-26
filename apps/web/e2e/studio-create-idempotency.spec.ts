import { expect, test } from "@playwright/test";
import { API_BASE } from "./helpers";

const DRAFT_KEY = "booker.eventStudioMapDraft";
const SUBMIT_KEY = "booker.eventStudioSubmitKey";
const PENDING_KEY = `${SUBMIT_KEY}:pending`;
const draft = {
  title: "Событие с неопределённым созданием", kind: "Свадьба", city: "Москва",
  date: "", startsAt: "17:00", endsAt: "23:00", guests: 80,
  talentIds: ["a1"], venueId: "v1", requirements: ["Звук и свет"], version: 9,
};

test("lost event-create acknowledgement retains pending body after missing draft reload and recovers without request writes", async ({ page }) => {
  const creates: { key: string | undefined; body: string | null }[] = [];
  let requestPosts = 0;
  let capable = true;
  let eventReads = 0;
  await page.route("https://**", (route) => route.abort());
  await page.route(`${API_BASE}/**`, async (route) => {
    const path = new URL(route.request().url()).pathname;
    const method = route.request().method();
    const headers = { "access-control-allow-origin": "*", "access-control-allow-headers": "content-type,authorization,x-booker-org,idempotency-key", "access-control-allow-methods": "GET,POST,OPTIONS" };
    if (method === "OPTIONS") return route.fulfill({ status: 204, headers });
    const reply = (json: unknown, status = 200) => route.fulfill({ status, headers, json });
    if (path === "/health") return reply(capable ? { ok: true, event_create_idempotency_v1: true } : { ok: true });
    if (path === "/me") return reply({ id: "actor-fixture", email: "fixture@booker.test", organizations: [{ id: "org-fixture", kind: "customer", role: "owner", name: "Fixture" }], active_organization_id: "org-fixture" });
    if (path === "/catalog/search") return reply({ items: [{ id: "a1", name: "DJ", city: "Москва", category: "dj" }], venues: [{ id: "v1", name: "Зал", city: "Москва", category: "venue" }] });
    if (path === "/events" && method === "POST") {
      creates.push({ key: route.request().headers()["idempotency-key"], body: route.request().postData() });
      return creates.length === 1
        ? reply({ detail: "Synthetic lost acknowledgement" }, 503)
        : reply({ id: "recovered-event", replayed: true, requirements: [] });
    }
    if (path.endsWith("/requests") && method === "POST") requestPosts++;
    if (path === "/events/recovered-event" && method === "GET") eventReads++;
    return reply({ items: [] });
  });
  await page.addInitScript(({ draft, draftKey, pendingKey }) => {
    localStorage.setItem("booker.token", "synthetic-customer");
    localStorage.setItem("booker.org", "org-fixture");
    if (!localStorage.getItem(draftKey) && !sessionStorage.getItem(pendingKey)) {
      localStorage.setItem(draftKey, JSON.stringify({ draft, savedAt: new Date().toISOString() }));
    }
  }, { draft, draftKey: DRAFT_KEY, pendingKey: PENDING_KEY });
  await page.goto("/events/new?event_studio_map_v1=1&m04=0#review");
  await expect(page.getByLabel("Название события")).toHaveValue(draft.title, { timeout: 15_000 });
  await page.getByRole("button", { name: "Отправить заявку" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "Не удалось подтвердить создание события" })).toBeVisible();
  expect(creates).toHaveLength(1);
  const key = creates[0].key;
  expect(key).toBeTruthy();
  const pending = await page.evaluate((k) => JSON.parse(sessionStorage.getItem(k) || "{}"), PENDING_KEY);
  expect(pending).toMatchObject({ key, actorId: "actor-fixture", orgId: "org-fixture", body: creates[0].body, draft });
  expect(JSON.stringify(pending)).not.toContain("synthetic-customer");
  await page.evaluate((k) => localStorage.removeItem(k), DRAFT_KEY);
  await page.reload();
  await expect(page.getByLabel("Название события")).toHaveValue(draft.title);
  capable = false;
  await page.getByRole("button", { name: "Отправить заявку" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "Безопасное создание события временно недоступно" })).toBeVisible();
  expect(creates).toHaveLength(1);
  capable = true;
  await page.reload();
  await expect(page.getByLabel("Название события")).toHaveValue(draft.title);
  await page.getByRole("button", { name: "Отправить заявку" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "Событие создано. Не удалось подтвердить отправку всех запросов." })).toBeVisible();
  await expect(page.getByRole("link", { name: "Открыть событие" })).toHaveAttribute("href", "/events/recovered-event");
  expect(creates).toEqual([creates[0], creates[0]]);
  expect(requestPosts).toBe(0);
  expect(eventReads).toBe(0);
  await page.reload();
  await expect(page.getByRole("link", { name: "Открыть событие" })).toBeVisible();
  expect(creates).toHaveLength(2);
});
