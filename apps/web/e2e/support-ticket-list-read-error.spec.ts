import { expect, test, type Page } from "@playwright/test";
import { API_BASE } from "./helpers";

const actor = "support-list-actor";
const org = "support-list-org";
const sessionId = "support-list-session";
const ticketId = "support-list-ticket";
const subject = "Ранее переданное обращение";

async function mockList(page: Page, failFirst: boolean) {
  let recovered = !failFirst;
  let reads = 0;
  let writes = 0;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const ticket = { id: ticketId, ticket_number: "B-456", category: "technical", subject, status: "open", body: "Fixture", state_version: 1, messages: [] };
  await page.addInitScript(({ actor, org, sessionId, failFirst }) => {
    localStorage.setItem("booker.token", "synthetic-support-list");
    localStorage.setItem("booker.org", org);
    if (failFirst) localStorage.setItem(`booker.support.assistantSession.${actor}.${org}`, sessionId);
  }, { actor, org, sessionId, failFirst });
  await page.route("https://**", (route) => route.abort());
  await page.route(`${API_BASE}/**`, async (route) => {
    const path = new URL(route.request().url()).pathname;
    const method = route.request().method();
    const headers = { "access-control-allow-origin": "*", "access-control-allow-headers": "content-type,authorization,x-booker-org,idempotency-key,if-match", "access-control-allow-methods": "GET,POST,OPTIONS" };
    if (method === "OPTIONS") return route.fulfill({ status: 204, headers });
    const reply = (json: unknown, status = 200) => route.fulfill({ status, headers, json });
    if (path === "/me") return reply({ id: actor, email: "fixture@booker.test", organizations: [{ id: org, name: "Fixture", kind: "customer", role: "owner" }], active_organization_id: org });
    if (path.startsWith("/support") && method !== "GET") {
      writes++;
      return reply({ detail: "Unexpected mutation" }, 500);
    }
    if (path === "/support/tickets") {
      reads++;
      if (!recovered) {
        await gate;
        return reply({ detail: "Synthetic list failure" }, 503);
      }
      return reply({ items: failFirst ? [ticket] : [] });
    }
    if (path === `/support/assistant/sessions/${sessionId}`) return reply({
      id: sessionId, status: "escalated", ticket_id: ticketId,
      messages: [{ id: "prior-exchange", user_message: "Старый вопрос", assistant_message: "Предыдущий ответ", intent: "support", outcome: "answered", needs_human: true, source_ids: [], created_at: "2026-12-20T10:00:00Z" }],
    });
    if (path === `/support/tickets/${ticketId}`) return reply(ticket);
    return reply({ items: [] });
  });
  return { release, recover: () => { recovered = true; }, reads: () => reads, writes: () => writes };
}

test("ticket list loading and failed GET are not empty; read-only retry restores existing tickets", async ({ page }) => {
  const fixture = await mockList(page, true);
  try {
    await page.goto("/support");
    const list = page.getByRole("heading", { name: "Мои обращения" }).locator("..");
    await expect.poll(fixture.reads).toBeGreaterThan(0);
    await expect.soft(list.getByRole("status").filter({ hasText: "Загружаем обращения" })).toBeVisible({ timeout: 3000 });
    await expect.soft(list.getByText("Пока пусто.")).toHaveCount(0);
    fixture.release();
    await expect(list.getByRole("alert").filter({ hasText: "Не удалось загрузить обращения" })).toBeVisible();
    await expect(list.getByText("Пока пусто.")).toHaveCount(0);
    await expect(page.getByRole("heading", { name: subject })).toBeVisible();
    await expect(page.getByText("Предыдущий ответ", { exact: false })).toBeVisible();
    const reads = fixture.reads();
    fixture.recover();
    await list.getByRole("button", { name: "Повторить загрузку обращений" }).click();
    await expect(list.getByRole("button", { name: new RegExp(subject) })).toBeVisible();
    await expect(list.getByRole("alert")).toHaveCount(0);
    await expect(list.getByText("Пока пусто.")).toHaveCount(0);
    await expect(page.getByRole("heading", { name: subject })).toBeVisible();
    await expect(page.getByText("Предыдущий ответ", { exact: false })).toBeVisible();
    expect(fixture.reads()).toBeGreaterThan(reads);
    expect(fixture.writes()).toBe(0);
  } finally {
    fixture.release();
  }
});

test("successful empty ticket list retains genuine empty state", async ({ page }) => {
  const fixture = await mockList(page, false);
  await page.goto("/support");
  const list = page.getByRole("heading", { name: "Мои обращения" }).locator("..");
  await expect.poll(fixture.reads).toBeGreaterThan(0);
  await expect(list.getByText("Пока пусто.")).toBeVisible();
  await expect(list.getByRole("alert")).toHaveCount(0);
  await expect(list.getByRole("button", { name: "Повторить загрузку обращений" })).toHaveCount(0);
  expect(fixture.writes()).toBe(0);
});
