import { expect, test, type Page } from "@playwright/test";
import { API_BASE, apiHealth, getJson, injectSession, seedSameSlotHoldRace } from "./helpers";

type Room = { status: string; hold: { status: string } | null };

async function clickHold(page: Page, bookingId: string) {
  const button = page.locator(".deal-aside").getByRole("button", { name: "Удержать дату" });
  const response = page.waitForResponse(res =>
    res.request().method() === "POST" && new URL(res.url()).pathname.endsWith(`/bookings/${bookingId}/hold`),
  );
  await button.click();
  return (await response).status();
}

test("E09: второй клиент видит конфликт удержания одного слота", async ({ browser, baseURL, page, request }) => {
  test.setTimeout(120_000);
  test.skip(!(await apiHealth(request)), `API недоступен (${API_BASE})`);
  const race = await seedSameSlotHoldRace(request);
  const orgId = race.customer.orgId;
  const second = await browser.newContext({ baseURL });
  try {
    const other = await second.newPage();
    await Promise.all([
      injectSession(page, race.customer.token, orgId),
      injectSession(other, race.customer2.token, orgId),
    ]);
    await Promise.all([
      page.goto(`/deals/${race.bookingId}`),
      other.goto(`/deals/${race.bookingId2}`),
    ]);
    const retry = other.locator(".deal-aside").getByRole("button", { name: "Удержать дату" });
    await expect(retry).toBeEnabled();
    expect(await clickHold(page, race.bookingId)).toBe(200);
    await expect(page.locator(".deal-title-row .chip")).toHaveText("Дата удерживается");
    await expect(page.locator(".deal-aside .hold-gold")).toBeVisible();

    expect(await clickHold(other, race.bookingId2)).toBe(409);
    await expect(other.locator(".deal-page-body").getByText("Слот уже удерживается или подтверждён")).toBeVisible();
    await expect(retry).toBeEnabled();
    await expect(other.locator(".deal-aside .hold-gold")).toHaveCount(0);
    await expect(page.locator(".deal-aside .hold-gold")).toBeVisible();

    const [winner, loser] = await Promise.all([
      getJson<Room>(request, `/deal-room/${race.bookingId}`, race.customer.token, orgId),
      getJson<Room>(request, `/deal-room/${race.bookingId2}`, race.customer2.token, orgId),
    ]);
    expect(winner.status).toBe("DateHeld");
    expect(winner.hold?.status).toBe("active");
    expect(loser.status).toBe("Negotiation");
    expect(loser.hold?.status).not.toBe("active");
  } finally {
    await second.close();
  }
});
