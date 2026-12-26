import { expect, test } from "@playwright/test";
import { API_BASE, apiHealth, getJson, injectSession, postJson, seedNegotiation } from "./helpers";

test("customer dashboard retries unavailable deal detail without hiding known offers or planning warnings", async ({ page, request }) => {
  test.setTimeout(90_000);
  test.skip(!(await apiHealth(request)), "API недоступен");
  const startsAt = new Date(Date.now() + 40 * 86400_000).toISOString();
  const endsAt = new Date(Date.parse(startsAt) + 4 * 3600_000).toISOString();
  const ctx = await seedNegotiation(request, { slotStartsAt: startsAt, slotEndsAt: endsAt });
  const orgId = ctx.customer.orgId;

  const otherTitle = "E2E доступное предложение";
  const event = await postJson<{ id: string }>(request, "/events", ctx.customer.token, {
    organization_id: orgId, title: otherTitle, event_date: ctx.startsAt, guest_count: 70, budget_rub: 150_000,
  }, orgId);
  const req = await postJson<{ id: string }>(request, `/events/${event.id}/requests`, ctx.customer.token, {
    resource_type: "artist", resource_id: ctx.artistId,
  }, orgId);
  const offer = await postJson<{ booking_id: string }>(request, `/requests/${req.id}/offers`, ctx.owner.token, {
    honorarium_rub: 95000, slot_id: ctx.slotId, terms: "E2E второе предложение",
  }, ctx.owner.orgId);

  await postJson(request, `/offers/${ctx.offerId}/ack`, ctx.owner.token, {
    side: "supplier", quote_id: ctx.quoteId,
  }, ctx.owner.orgId);
  await postJson(request, `/offers/${ctx.offerId}/ack`, ctx.customer.token, {
    side: "customer", quote_id: ctx.quoteId,
  }, orgId);
  await postJson(request, `/bookings/${ctx.bookingId}/hold`, ctx.customer.token, {}, orgId);
  const held = await getJson<{ status: string; hold: { status: string; expires_at: string } }>(
    request, `/deal-room/${ctx.bookingId}`, ctx.customer.token, orgId,
  );
  expect(held.status).toBe("DateHeld");
  expect(held.hold.status).toBe("active");
  const known = await getJson<{ status: string }>(request, `/deal-room/${offer.booking_id}`, ctx.customer.token, orgId);
  expect(known.status).toBe("Negotiation");

  const otherOrg = await postJson<{ id: string }>(request, "/orgs", ctx.customer.token, {
    name: "E2E другая организация", kind: "customer", confirm_another_workspace: true,
  }, orgId);
  await postJson(request, "/me/active-org", ctx.customer.token, { organization_id: orgId }, orgId);
  let failRead = true;
  let delayRead = false;
  let started!: () => void;
  let release!: () => void;
  const readStarted = new Promise<void>((resolve) => { started = resolve; });
  const readReleased = new Promise<void>((resolve) => { release = resolve; });
  await page.route(`${API_BASE}/deal-room/${ctx.bookingId}`, async (route) => {
    if (failRead) await route.fulfill({ status: 503, json: { detail: "Synthetic deal read failure" } });
    else if (delayRead) {
      const response = await route.fetch();
      started();
      await readReleased;
      await route.fulfill({ response });
    } else await route.continue();
  });
  await page.route(`${API_BASE}/events/${event.id}`, (route) =>
    route.fulfill({ status: 503, json: { detail: "Synthetic planning read failure" } }));
  await injectSession(page, ctx.customer.token, orgId);
  await page.evaluate(() => localStorage.removeItem("booker.org"));
  await page.goto("/cabinet/customer");
  const main = page.locator("main.cabinet-customer[data-cabinet-section='home']");
  const visibleOffer = main.locator(`.cabinet-deal-card a[href="/deals/${offer.booking_id}"]`);
  const hiddenHold = main.locator(`.cabinet-deal-card a[href="/deals/${ctx.bookingId}"]`);
  const alert = main.getByRole("alert").filter({ hasText: "Не удалось загрузить данные некоторых сделок" });
  const planning = main.getByText("Не удалось загрузить состав некоторых событий.", { exact: false });

  await expect(visibleOffer).toBeVisible({ timeout: 15000 });
  await expect(hiddenHold).toHaveCount(0);
  await expect(planning).toBeVisible();
  await expect(alert).toBeVisible();
  const offerMetric = main.locator(".cabinet-metric").filter({ has: page.getByText("Новые предложения", { exact: true }) }).locator(".cabinet-metric-value");
  const holdMetric = main.locator(".cabinet-metric").filter({ has: page.getByText("Удержания", { exact: true }) }).locator(".cabinet-metric-value");
  await expect(offerMetric).toHaveText("≥1");
  await expect(holdMetric).toHaveText("—");
  const retry = alert.getByRole("button", { name: "Повторить загрузку" });
  await expect(retry).toBeEnabled();

  // Hold a real response from the old scope until the selected organization changes.
  failRead = false;
  delayRead = true;
  await retry.click();
  await readStarted;
  await page.evaluate((id) => localStorage.setItem("booker.org", id), otherOrg.id);
  release();
  await expect(retry).toBeEnabled();
  await expect(hiddenHold).toHaveCount(0);
  await expect(visibleOffer).toHaveCount(1);

  // The original loaded scope can safely recover the failed room.
  await page.evaluate((id) => localStorage.setItem("booker.org", id), orgId);
  delayRead = false;
  await retry.click();
  await expect(hiddenHold).toBeVisible();
  await expect(main.getByRole("heading", { name: "Срок удержания заканчивается" })).toBeVisible();
  await expect(visibleOffer).toBeVisible();
  await expect(planning).toBeVisible();
  await expect(alert).toHaveCount(0);
  await expect(offerMetric).toHaveText("1");
  await expect(holdMetric).toHaveText("1");
});
