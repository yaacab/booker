import { expect, test, type Page } from "@playwright/test";
import { API_BASE } from "./helpers";

const orgId = "venue-deal-partial-org";
const warning = "Не удалось загрузить данные некоторых сделок. Проверьте сделки или повторите загрузку.";

async function mockVenueDeals(page: Page) {
  let recover = false;
  let writes = 0;
  let negotiationReads = 0;
  let holdReads = 0;
  const eventDate = new Date(Date.now() + 72 * 3_600_000).toISOString();
  const holdExpiry = new Date(Date.now() + 24 * 3_600_000).toISOString();
  const negotiation = { id: "negotiation-fixture", event_title: "Тестовое согласование", status: "Negotiation", event_date: eventDate };
  const hold = { id: "hold-fixture", event_title: "Тестовое удержание", status: "DateHeld", event_date: eventDate };
  const quote = { quote_id: "quote-fixture", honorarium_rub: 10000, total_rub: 10000, customer_ack: false, supplier_ack: true };
  await page.addInitScript(({ orgId }) => {
    localStorage.setItem("booker.token", "synthetic-venue-deal-partial");
    localStorage.setItem("booker.org", orgId);
  }, { orgId });
  await page.route(`${API_BASE}/**`, async (route) => {
    const { pathname } = new URL(route.request().url());
    const method = route.request().method();
    const headers = {
      "access-control-allow-origin": "*",
      "access-control-allow-headers": "authorization,content-type,x-booker-org",
      "access-control-allow-methods": "GET,POST,PATCH,DELETE,OPTIONS",
    };
    if (method === "OPTIONS") {
      await route.fulfill({ status: 204, headers });
      return;
    }
    const reply = (json: unknown, status = 200) => route.fulfill({ status, headers, json });
    if (method !== "GET" && pathname !== "/analytics/events") {
      writes++;
      return reply({ detail: "Unexpected mutation" }, 500);
    }
    if (pathname === "/me") {
      return reply({ email: "fixture@booker.test", organizations: [{ id: orgId, name: "Площадка для теста", kind: "venue", role: "viewer" }], active_organization_id: orgId });
    }
    if (pathname === "/bookings") return reply({ items: [negotiation, hold] });
    if (pathname === "/requests") return reply({ items: [{ id: "request-fixture", event_title: "Независимая заявка", status: "New", event_date: eventDate, offer_id: null, booking_id: null, slot_id: null, honorarium_rub: null }] });
    if (pathname.endsWith("/supply-completeness")) return reply({ applicable: false, score: 0 });
    if (pathname.endsWith("/reputation")) return reply({ review_count: 0, show_rating: false });
    if (pathname === "/deal-room/" + negotiation.id) {
      negotiationReads++;
      return reply({ ...negotiation, booking_id: negotiation.id, quote });
    }
    if (pathname === "/deal-room/" + hold.id) {
      holdReads++;
      return recover
        ? reply({ ...hold, booking_id: hold.id, quote, hold: { status: "active", expires_at: holdExpiry } })
        : reply({ detail: "Synthetic detail failure" }, 503);
    }
    return reply({ items: [] });
  });
  return { recover: () => { recover = true; }, writes: () => writes, holdReads: () => holdReads, negotiationReads: () => negotiationReads };
}

for (const section of ["home", "requests"] as const) {
  test(`venue ${section} preserves readable deals and reports incomplete details until retry succeeds`, async ({ page }) => {
    const fixture = await mockVenueDeals(page);
    await page.goto(section === "home" ? "/cabinet/venue" : "/cabinet/venue/requests");
    const negotiation = page.getByRole("region", { name: "Предложения и согласование" });
    await expect(negotiation.getByRole("heading", { name: "Тестовое согласование" })).toBeVisible({ timeout: 15_000 });
    await expect(page.getByText("Независимая заявка", { exact: true }).first()).toBeVisible();
    await expect(page.getByRole("alert").filter({ hasText: warning })).toBeVisible();
    await expect(page.getByRole("region", { name: "Истекающие предложения" })).toHaveCount(0);
    if (section === "home") {
      await expect(page.getByText("Активные удержания", { exact: true }).locator("..")).toContainText("≥0");
    }
    const readsBefore = fixture.holdReads();
    const successfulReadsBefore = fixture.negotiationReads();
    const retry = page.getByRole("button", { name: "Повторить загрузку сделок" });
    await retry.click();
    await expect.poll(fixture.holdReads).toBeGreaterThan(readsBefore);
    await expect(retry).toBeEnabled();
    await expect(page.getByRole("alert").filter({ hasText: warning })).toBeVisible();
    await expect(negotiation.getByRole("heading", { name: "Тестовое согласование" })).toBeVisible();
    fixture.recover();
    await retry.click();
    await expect(page.getByRole("region", { name: "Истекающие предложения" }).getByText("Тестовое удержание", { exact: true })).toBeVisible();
    await expect(negotiation.getByRole("heading", { name: "Тестовое согласование" })).toBeVisible();
    await expect(page.getByRole("alert").filter({ hasText: warning })).toHaveCount(0);
    await expect(page.getByText("Независимая заявка", { exact: true }).first()).toBeVisible();
    if (section === "home") {
      await expect(page.getByText("Активные удержания", { exact: true }).locator("..")).not.toContainText("≥");
    }
    expect(fixture.holdReads()).toBeGreaterThan(readsBefore);
    expect(fixture.negotiationReads()).toBe(successfulReadsBefore);
    expect(fixture.writes()).toBe(0);
  });
}
