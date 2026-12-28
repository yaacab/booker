import { expect, test, type Page } from "@playwright/test";
import { API_BASE } from "./helpers";

const actor = "support-restore-actor";
const org = "support-restore-org";
const sessionId = "support-restore-fixture";
const ticketId = "linked-ticket-fixture";
const storageKey = `booker.support.assistantSession.${actor}.${org}`;
const priorMessage = "Предыдущий ответ помощника";
const ticketSubject = "Ранее переданный вопрос";
const bookingId = "11111111-1111-4111-8111-111111111111";

async function mockRestore(page: Page, mode: "session" | "ticket" | "404" | "booking-mismatch") {
  let recovered = false;
  let sessionGets = 0;
  let ticketGets = 0;
  let writes = 0;
  const key = mode === "booking-mismatch" ? `${storageKey}.booking.${bookingId}` : storageKey;
  await page.addInitScript(({ key, sessionId, org }) => {
    localStorage.setItem("booker.token", "synthetic-support-restore");
    localStorage.setItem("booker.org", org);
    if (!sessionStorage.getItem("support-restore-initialized")) {
      localStorage.setItem(key, sessionId);
      sessionStorage.setItem("support-restore-initialized", "1");
    }
  }, { key, sessionId, org });
  await page.route("https://**", (route) => route.abort());
  await page.route(`${API_BASE}/**`, async (route) => {
    const { pathname } = new URL(route.request().url());
    const method = route.request().method();
    const headers = { "access-control-allow-origin": "*", "access-control-allow-headers": "content-type,authorization,x-booker-org,idempotency-key,if-match", "access-control-allow-methods": "GET,POST,OPTIONS" };
    if (method === "OPTIONS") return route.fulfill({ status: 204, headers });
    const reply = (json: unknown, status = 200) => route.fulfill({ status, headers, json });
    if (pathname === "/me") return reply({ id: actor, email: "fixture@booker.test", organizations: [{ id: org, name: "Fixture", kind: "customer", role: "owner" }], active_organization_id: org });
    if (pathname.startsWith("/support") && method !== "GET") {
      writes++;
      return reply({ detail: "Unexpected support mutation" }, 500);
    }
    if (pathname === `/support/assistant/sessions/${sessionId}`) {
      sessionGets++;
      if (mode === "404") return reply({ detail: "Missing fixture" }, 404);
      if (mode === "session" && !recovered) return reply({ detail: "Synthetic session read error" }, 503);
      return reply({
        id: sessionId, status: mode === "ticket" ? "escalated" : "active",
        ticket_id: mode === "ticket" ? ticketId : null,
        related_type: mode === "booking-mismatch" ? "booking" : null,
        related_id: mode === "booking-mismatch" ? "another-booking" : null,
        messages: [{ id: "prior-exchange", user_message: "Старый вопрос", assistant_message: priorMessage, intent: "support", outcome: "answered", needs_human: false, source_ids: [], created_at: "2026-12-20T10:00:00Z" }],
      });
    }
    if (pathname === `/support/tickets/${ticketId}`) {
      ticketGets++;
      if (!recovered) return reply({ detail: "Synthetic linked ticket read error" }, 503);
      return reply({ id: ticketId, ticket_number: "B-123", category: "technical", subject: ticketSubject, status: "open", body: "Fixture", state_version: 1, messages: [] });
    }
    return reply({ items: [] });
  });
  return { key, recover: () => { recovered = true; }, sessionGets: () => sessionGets, ticketGets: () => ticketGets, writes: () => writes };
}

test("temporary session GET failure retains the known conversation and retry is read-only", async ({ page }) => {
  const fixture = await mockRestore(page, "session");
  await page.goto("/support");
  const input = page.getByLabel("Сообщение помощнику");
  await expect(page.getByRole("alert").filter({ hasText: "Не удалось восстановить диалог" })).toBeVisible({ timeout: 15_000 });
  expect(await page.evaluate((key) => localStorage.getItem(key), fixture.key)).toBe(sessionId);
  await expect(page.getByText("Опишите вопрос — сессия создастся при первой отправке.")).toHaveCount(0);
  await expect(input).toBeDisabled();
  await page.reload();
  await expect(page.getByRole("alert").filter({ hasText: "Не удалось восстановить диалог" })).toBeVisible();
  expect(await page.evaluate((key) => localStorage.getItem(key), fixture.key)).toBe(sessionId);
  await expect(input).toBeDisabled();
  const reads = fixture.sessionGets();
  fixture.recover();
  await page.getByRole("button", { name: "Повторить загрузку диалога" }).click();
  await expect(page.getByText(priorMessage, { exact: false })).toBeVisible();
  await expect(input).toBeEnabled();
  expect(fixture.sessionGets()).toBeGreaterThan(reads);
  expect(await page.evaluate((key) => localStorage.getItem(key), fixture.key)).toBe(sessionId);
  expect(fixture.writes()).toBe(0);
});

test("temporary linked-ticket GET failure preserves confirmed dialogue and retries only the ticket", async ({ page }) => {
  const fixture = await mockRestore(page, "ticket");
  await page.goto("/support");
  await expect(page.getByText(priorMessage, { exact: false })).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole("alert").filter({ hasText: "Не удалось загрузить связанное обращение" })).toBeVisible();
  expect(await page.evaluate((key) => localStorage.getItem(key), fixture.key)).toBe(sessionId);
  await expect(page.getByLabel("Сообщение помощнику")).toBeDisabled();
  const sessions = fixture.sessionGets();
  const tickets = fixture.ticketGets();
  fixture.recover();
  await page.getByRole("button", { name: "Повторить загрузку обращения" }).click();
  await expect(page.getByRole("heading", { name: ticketSubject })).toBeVisible();
  await expect(page.getByText(priorMessage, { exact: false })).toBeVisible();
  await expect(page.getByRole("button", { name: "Новый вопрос помощнику" })).toBeEnabled();
  expect(fixture.sessionGets()).toBe(sessions);
  expect(fixture.ticketGets()).toBeGreaterThan(tickets);
  expect(await page.evaluate((key) => localStorage.getItem(key), fixture.key)).toBe(sessionId);
  await page.getByRole("button", { name: "Новый вопрос помощнику" }).click();
  await expect(page.getByLabel("Сообщение помощнику")).toBeEnabled();
  await expect(page.getByText(priorMessage, { exact: false })).toHaveCount(0);
  await expect(page.getByRole("heading", { name: ticketSubject })).toBeVisible();
  expect(await page.evaluate((key) => localStorage.getItem(key), fixture.key)).toBeNull();
  expect(fixture.writes()).toBe(0);
});

for (const mode of ["404", "booking-mismatch"] as const) {
  test(`terminal ${mode} retains the existing fresh-question behavior`, async ({ page }) => {
    const fixture = await mockRestore(page, mode);
    await page.goto(mode === "booking-mismatch" ? `/support?booking=${bookingId}` : "/support");
    await expect.poll(() => fixture.sessionGets()).toBeGreaterThan(0);
    await expect(page.getByLabel("Сообщение помощнику")).toBeEnabled({ timeout: 15_000 });
    await expect(page.getByText("Опишите вопрос — сессия создастся при первой отправке.")).toBeVisible();
    expect(await page.evaluate((key) => localStorage.getItem(key), fixture.key)).toBeNull();
    await expect(page.getByText(priorMessage, { exact: false })).toHaveCount(0);
    expect(fixture.writes()).toBe(0);
  });
}
