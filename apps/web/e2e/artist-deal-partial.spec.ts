import { expect, test } from "@playwright/test";
import { API_BASE, injectSession, postJson, seedNegotiation } from "./helpers";

const PARTIAL_WARNING = "Не удалось загрузить данные некоторых сделок. Проверьте сделки или повторите загрузку.";

test("artist cabinet retains known deals and retries only missing active deal details", async ({ page, request }) => {
  const future = (days: number, hour: number) => {
    const date = new Date(Date.now() + days * 86_400_000);
    date.setUTCHours(hour, 0, 0, 0);
    return date.toISOString();
  };
  const available = await seedNegotiation(request, { slotStartsAt: future(7, 18), slotEndsAt: future(7, 22) });
  const held = await seedNegotiation(request, { slotStartsAt: future(9, 18), slotEndsAt: future(9, 22) });
  expect(held.owner.orgId).toBe(available.owner.orgId);
  for (const ctx of [available, held]) {
    await postJson(request, `/offers/${ctx.offerId}/ack`, ctx.owner.token, {
      side: "supplier", quote_id: ctx.quoteId,
    }, ctx.owner.orgId);
  }
  await postJson(request, `/offers/${held.offerId}/ack`, held.customer.token, {
    side: "customer", quote_id: held.quoteId,
  }, held.customer.orgId);
  await postJson(request, `/bookings/${held.bookingId}/hold`, held.customer.token, undefined, held.customer.orgId);

  await injectSession(page, held.owner.token, held.owner.orgId);
  let fail = true;
  let heldRequests = 0;
  let availableRequests = 0;
  const failedPath = `/deal-room/${held.bookingId}`;
  const availablePath = `/deal-room/${available.bookingId}`;
  await page.route(`**${availablePath}`, async (route) => {
    if (route.request().method() === "GET") availableRequests += 1;
    await route.fallback();
  });
  await page.route(`**${failedPath}`, async (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    heldRequests += 1;
    if (fail) return route.fulfill({ status: 503, json: { detail: "private upstream deal detail" } });
    await route.fallback();
  });

  for (const path of ["/cabinet/performer", "/cabinet/performer/requests"]) {
    fail = true;
    await page.goto(path);
    const known = page.getByRole("region", { name: "Предложения и согласование" });
    await expect(known.getByRole("heading", { name: available.eventTitle })).toBeVisible({ timeout: 20_000 });
    await expect(page.getByRole("alert").filter({ hasText: PARTIAL_WARNING })).toBeVisible();
    await expect(page.getByText("private upstream deal detail")).toHaveCount(0);
    if (path === "/cabinet/performer") {
      const metric = page.locator(".cabinet-metric").filter({ hasText: "Ждут заказчика" });
      await expect(metric.locator(".cabinet-metric-value")).toHaveText("≥1");
    }

    const failedBefore = heldRequests;
    const availableBefore = availableRequests;
    fail = false;
    const restored = page.waitForResponse((response) => response.url() === `${API_BASE}${failedPath}` && response.request().method() === "GET");
    await page.getByRole("button", { name: "Повторить загрузку сделок" }).click();
    expect((await restored).status()).toBe(200);
    await expect(page.getByRole("alert").filter({ hasText: PARTIAL_WARNING })).toHaveCount(0);
    await expect(page.getByRole("region", { name: "Даты удерживаются" }).getByRole("heading", { name: held.eventTitle })).toBeVisible();
    await expect(known.getByRole("heading", { name: available.eventTitle })).toBeVisible();
    expect(heldRequests).toBe(failedBefore + 1);
    expect(availableRequests).toBe(availableBefore);
    if (path === "/cabinet/performer") {
      const metric = page.locator(".cabinet-metric").filter({ hasText: "Ждут заказчика" });
      await expect(metric.locator(".cabinet-metric-value")).toHaveText("1");
    }
  }
});
