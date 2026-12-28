import { expect, test } from "@playwright/test";
import {
  API_BASE,
  apiHealth,
  DEMO_ACCOUNTS,
  getJson,
  injectSession,
  login,
  postJson,
  register,
  seedCrossRoleEvent,
} from "./helpers";

test.describe("Cross-role E2E §7.5.11", () => {
  test.setTimeout(120_000);

  test("полный цикл: customer → performer + venue → offers → ack → hold → cancel одной позиции", async ({
    page,
    request,
  }) => {
    test.skip(!(await apiHealth(request)), `API недоступен (${API_BASE})`);

    const ctx = await seedCrossRoleEvent(request);
    let artistBookingId = "";
    let venueBookingId = "";
    let artistOfferId = "";
    let artistQuoteId = "";

    await test.step("performer: заявка и OfferVersion через UI", async () => {
      await injectSession(page, ctx.artist.token, ctx.artist.orgId);
      await page.goto("/cabinet/performer");
      await expect(page.getByRole("heading", { name: "Новые заявки" })).toBeVisible({ timeout: 15_000 });
      await expect(page.getByText(ctx.eventTitle)).toBeVisible();
      await page.getByRole("article").filter({ hasText: ctx.eventTitle })
        .getByRole("link", { name: "Ответить на заявку" }).click();
      await page.getByRole("list", { name: "Выбор заявки" })
        .getByRole("button", { name: new RegExp(ctx.eventTitle) }).click();
      const detail = page.getByTestId("performer-requests-inbox");
      await expect(detail.getByRole("heading", { name: ctx.eventTitle })).toBeVisible();
      await detail.getByRole("button", { name: "Создать предложение" }).click();
      await expect(page).toHaveURL(/\/deals\//, { timeout: 15_000 });
      artistBookingId = page.url().split("/deals/")[1]?.split(/[?#]/)[0] ?? "";
      expect(artistBookingId).toBeTruthy();
      await expect(page.getByTestId("deal-room-accents")).toBeVisible();
      await expect(page.getByRole("heading", { name: "Райдер" })).toBeVisible();
      await page.getByText("Реквизиты сделки", { exact: true }).click();
      await expect(page.getByTestId("deal-room-ids")).toContainText(/quote_id: \S+/);
      await page.getByRole("button", { name: "Подтвердить условия" }).click();
      await expect(page.getByText("подтвердил только исполнитель").first()).toBeVisible({ timeout: 10_000 });
      const room = await getJson<{ offer_id: string; quote: { quote_id: string } }>(
        request,
        `/deal-room/${artistBookingId}`,
        ctx.artist.token,
        ctx.artist.orgId,
      );
      artistOfferId = room.offer_id;
      artistQuoteId = room.quote.quote_id;
    });

    await test.step("venue: заявка и OfferVersion через UI", async () => {
      await injectSession(page, ctx.venue.token, ctx.venue.orgId);
      await page.goto("/cabinet/venue");
      await expect(page.getByRole("heading", { name: "Новые заявки" })).toBeVisible({ timeout: 15_000 });
      await expect(page.getByText(ctx.eventTitle)).toBeVisible();
      await page.getByRole("article").filter({ hasText: ctx.eventTitle })
        .getByRole("link", { name: "Ответить на заявку" }).click();
      await page.getByRole("list", { name: "Выбор заявки" })
        .getByRole("button", { name: new RegExp(ctx.eventTitle) }).click();
      const detail = page.getByTestId("performer-requests-inbox");
      await expect(detail.getByRole("heading", { name: ctx.eventTitle })).toBeVisible();
      await detail.getByRole("button", { name: "Создать предложение" }).click();
      await expect(page).toHaveURL(/\/deals\//, { timeout: 15_000 });
      venueBookingId = page.url().split("/deals/")[1]?.split(/[?#]/)[0] ?? "";
      expect(venueBookingId).toBeTruthy();
      await expect(page.getByTestId("deal-room-accents")).toBeVisible();
      await expect(page.getByRole("heading", { name: "Зал" })).toBeVisible();
      await page.getByRole("button", { name: "Подтвердить условия" }).click();
      await expect(page.getByText("подтвердил только исполнитель").first()).toBeVisible({ timeout: 10_000 });
    });

    await test.step("изоляция прав: viewer не может ack", async () => {
      const viewer = await register(request, `e2e-viewer-${Date.now()}@booker.test`, "E2E Viewer");
      await postJson(
        request,
        `/orgs/${ctx.customer.orgId}/members`,
        ctx.customer.token,
        { user_id: viewer.user_id, role: "viewer" },
        ctx.customer.orgId,
      );
      const denied = await request.post(`${API_BASE}/offers/${artistOfferId}/ack`, {
        headers: {
          Authorization: `Bearer ${viewer.token}`,
          "Content-Type": "application/json",
          "X-Booker-Org": ctx.customer.orgId,
        },
        data: { side: "customer", quote_id: artistQuoteId },
      });
      expect(denied.status()).toBe(403);
    });

    await test.step("customer: подтверждает обе OfferVersion и удерживает даты", async () => {
      await injectSession(page, ctx.customer.token, ctx.customer.orgId);
      await page.goto("/cabinet/customer");
      await expect(page.getByRole("heading", { name: "Новые предложения" })).toBeVisible({ timeout: 15_000 });
      await expect(page.getByText(ctx.eventTitle).first()).toBeVisible();

      // E08: новая версия сбрасывает ack — hold недоступен, пока обе стороны не подтвердят снова
      const bumped = await postJson<{ honorarium_rub: number; active: boolean }>(
        request,
        `/offers/${artistOfferId}/versions`,
        ctx.artist.token,
        { honorarium_rub: 110_000, terms: "E2E: новая смета" },
        ctx.artist.orgId,
      );
      expect(bumped.active).toBe(false);
      const revisedRoom = await getJson<{
        quote: { quote_id: string; customer_ack: boolean; supplier_ack: boolean };
      }>(request, `/deal-room/${artistBookingId}`, ctx.artist.token, ctx.artist.orgId);
      expect(revisedRoom.quote.quote_id).not.toBe(artistQuoteId);
      expect(revisedRoom.quote).toMatchObject({ customer_ack: false, supplier_ack: false });
      await injectSession(page, ctx.artist.token, ctx.artist.orgId);
      await page.goto(`/deals/${artistBookingId}`);
      await page.getByRole("button", { name: "Подтвердить условия" }).click();
      await expect(page.getByText("подтвердил только исполнитель").first()).toBeVisible({ timeout: 10_000 });

      for (const bookingId of [artistBookingId, venueBookingId]) {
        await injectSession(page, ctx.customer.token, ctx.customer.orgId);
        await page.goto(`/deals/${bookingId}`);
        await expect(page.getByTestId("deal-room-accents")).toBeVisible();
        await expect(page.getByRole("heading", { name: "Состав" })).toBeVisible();
        await expect(page.getByRole("heading", { name: "Итог" })).toBeVisible();
        await page.getByRole("button", { name: "Подтвердить условия" }).click();
        await expect(page.getByText("подтверждено обеими сторонами").first()).toBeVisible({ timeout: 10_000 });
        await page.getByRole("button", { name: "Удержать дату" }).click();
        await expect(page.getByText("Дата удерживается").first()).toBeVisible({ timeout: 10_000 });
      }
    });

    await test.step("holds и статусы во всех кабинетах", async () => {
      await injectSession(page, ctx.customer.token, ctx.customer.orgId);
      await page.goto("/cabinet/customer");
      await expect(page.getByRole("heading", { name: "Срок удержания заканчивается" })).toBeVisible();

      await injectSession(page, ctx.artist.token, ctx.artist.orgId);
      await page.goto("/cabinet/performer");
      await expect(page.getByRole("heading", { name: "Даты удерживаются" })).toBeVisible();

      await injectSession(page, ctx.venue.token, ctx.venue.orgId);
      await page.goto("/cabinet/venue");
      await expect(page.getByRole("heading", { name: "Даты удерживаются" })).toBeVisible();
      await expect(page.getByRole("heading", { name: "Залы" })).toBeVisible();
    });

    await test.step("изоляция бюджета: quote с сервера, не ориентир бюджета события", async () => {
      const room = await getJson<{ quote: { honorarium_rub: number; total_rub: number } }>(
        request,
        `/deal-room/${artistBookingId}`,
        ctx.customer.token,
        ctx.customer.orgId,
      );
      // After E08 bump the active quote is 110_000 — must not equal event budget (500_000).
      expect(room.quote.honorarium_rub).toBe(110_000);
      expect(room.quote.total_rub).toBeGreaterThanOrEqual(room.quote.honorarium_rub);
      expect(room.quote.total_rub).toBeLessThan(500_000);
    });

    await test.step("отмена artist не ломает venue", async () => {
      const cancelled = await postJson<{ status: string; request_status: string }>(
        request,
        `/bookings/${artistBookingId}/cancel`,
        ctx.customer.token,
        { reason: "E2E: замена DJ" },
        ctx.customer.orgId,
      );
      expect(cancelled.status).toBe("Cancelled");
      expect(cancelled.request_status).toBe("Cancelled");

      const venueRoom = await getJson<{ status: string; hold?: { status: string } }>(
        request,
        `/deal-room/${venueBookingId}`,
        ctx.customer.token,
        ctx.customer.orgId,
      );
      expect(venueRoom.status).not.toBe("Cancelled");
      expect(venueRoom.hold?.status).toBe("active");

      await injectSession(page, ctx.venue.token, ctx.venue.orgId);
      await page.goto("/cabinet/venue");
      await expect(page.getByRole("heading", { name: "Даты удерживаются" })).toBeVisible();
      await expect(page.getByText(ctx.eventTitle).first()).toBeVisible();

      await injectSession(page, ctx.artist.token, ctx.artist.orgId);
      await page.goto("/cabinet/performer");
      await expect(page.getByText(ctx.eventTitle)).not.toBeVisible();
    });
  });

  test("demo seed accounts доступны", async ({ request }) => {
    test.skip(!(await apiHealth(request)), `API недоступен (${API_BASE})`);
    for (const email of Object.values(DEMO_ACCOUNTS)) {
      const session = await login(request, email);
      expect(session.token).toBeTruthy();
    }
  });
});
