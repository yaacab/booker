import { expect, test } from "@playwright/test";
import {
  API_BASE,
  injectSession,
  postJson,
  register,
  seedCrossRoleEvent,
} from "./helpers";

test("archive request copy preserves linked and active states for owner and viewer", async ({
  page,
  request,
}, info) => {
  test.setTimeout(120_000);
  const ctx = await seedCrossRoleEvent(request);
  const observer = await register(request, `e2e-archive-viewer-${Date.now()}@booker.test`, "E2E Archive Viewer");
  await postJson(
    request,
    `/orgs/${ctx.artist.orgId}/members`,
    ctx.artist.token,
    { user_id: observer.user_id, role: "viewer" },
    ctx.artist.orgId,
  );
  await postJson(
    request,
    `/orgs/${ctx.venue.orgId}/members`,
    ctx.venue.token,
    { user_id: observer.user_id, role: "viewer" },
    ctx.venue.orgId,
  );

  const apiOrigin = new URL(API_BASE).origin;
  await page.route((url) => {
    const parsed = new URL(url);
    return parsed.origin === apiOrigin && parsed.pathname === "/requests";
  }, async (route) => {
    const response = await route.fetch();
    const payload = await response.json() as { items: Array<Record<string, unknown>> };
    const source = payload.items.find((item) => item.id === ctx.artistRequestId || item.id === ctx.venueRequestId);
    if (!source) throw new Error("Synthetic API request was not returned to its supplier organization");
    expect(source?.status).toBe("RequestSent");
    const requestId = String(source.id);
    const mockedItem = (
      suffix: string,
      status: string,
      eventTitle: string,
      offerId: string | null,
      bookingId: string | null,
    ) => ({
      ...source,
      id: `${requestId}-${suffix}`,
      status,
      event_title: eventTitle,
      event_date: ctx.eventDate,
      offer_id: offerId,
      booking_id: bookingId,
      slot_id: null,
    });
    // The API fixture creates real RequestSent rows; these variants are mocked UI responses only.
    await route.fulfill({
      response,
      json: {
        items: [
          mockedItem("archived-no-links", "Cancelled", ctx.eventTitle, null, null),
          mockedItem(
            "archived-booking",
            "Cancelled",
            `Архив со сделкой — ${ctx.eventTitle}`,
            "synthetic-offer-with-booking",
            "synthetic-booking-id",
          ),
          mockedItem(
            "archived-offer",
            "Cancelled",
            `Архив с предложением — ${ctx.eventTitle}`,
            "synthetic-offer-id",
            null,
          ),
          mockedItem("active", "RequestSent", `Активная заявка — ${ctx.eventTitle}`, null, null),
        ],
      },
    });
  });

  for (const subject of [
    { token: ctx.artist.token, orgId: ctx.artist.orgId, path: "/cabinet/performer/requests", role: "artist owner" },
    { token: observer.token, orgId: ctx.artist.orgId, path: "/cabinet/performer/requests", role: "artist viewer" },
    { token: ctx.venue.token, orgId: ctx.venue.orgId, path: "/cabinet/venue/requests", role: "venue owner" },
    { token: observer.token, orgId: ctx.venue.orgId, path: "/cabinet/venue/requests", role: "venue viewer" },
  ]) {
    await test.step(subject.role, async () => {
      await injectSession(page, subject.token, subject.orgId);
      await page.goto(subject.path);
      const detail = page.getByTestId("performer-requests-inbox");
      await page.getByRole("list", { name: "Выбор заявки" })
        .getByRole("button", { name: new RegExp(`^${ctx.eventTitle} \\d`) }).click();
      await expect(detail.getByRole("heading", { name: ctx.eventTitle })).toBeVisible();
      await expect(detail.getByText("Заявка в архиве")).toBeVisible();
      await expect(detail.getByText("Ответить на этот запрос нельзя")).toBeVisible();
      await expect(detail.getByText("Ответьте на запрос")).toHaveCount(0);
      await expect(detail.getByText("Предложения отправляет менеджер")).toHaveCount(0);
      await expect(detail.getByRole("button", { name: "Создать предложение" })).toHaveCount(0);
      await detail.screenshot({path:info.outputPath(`${subject.role.replace(" ","-")}-mock-archived.png`)});

      const requestList = page.getByRole("list", { name: "Выбор заявки" });
      const bookingTitle = `Архив со сделкой — ${ctx.eventTitle}`;
      await requestList.getByRole("button", { name: bookingTitle }).click();
      await expect(detail.getByText("Обсуждение события")).toBeVisible();
      await expect(detail.getByRole("link", { name: /Открыть сделку/ })).toHaveAttribute(
        "href",
        "/deals/synthetic-booking-id",
      );

      const offerTitle = `Архив с предложением — ${ctx.eventTitle}`;
      await requestList.getByRole("button", { name: offerTitle }).click();
      await expect(detail.getByText("Предложение отправлено")).toBeVisible();
      await expect(detail.getByText("Заказчик получит ваше предложение и сможет подтвердить условия.")).toBeVisible();

      const activeTitle = `Активная заявка — ${ctx.eventTitle}`;
      await requestList.getByRole("button", { name: activeTitle }).click();
      await expect(detail.getByText("Ответьте на запрос")).toBeVisible();
      if (subject.role.endsWith("owner")) {
        await expect(detail.getByRole("button", { name: "Создать предложение" })).toBeVisible();
      } else {
        await expect(detail.getByText("Предложения отправляет менеджер. Вам доступен просмотр заявки.")).toBeVisible();
      }
    });
  }
});
