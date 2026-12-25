import { expect, test } from "@playwright/test";
import {
  API_BASE,
  injectSession,
  postJson,
  register,
  seedCrossRoleEvent,
} from "./helpers";

test("archived request without offer or booking explains that owner and viewer cannot reply", async ({
  page,
  request,
}) => {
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

  await page.route((url) => new URL(url).origin === new URL(API_BASE).origin && new URL(url).pathname === "/requests", async (route) => {
    const response = await route.fetch();
    const payload = await response.json() as { items: Array<Record<string, unknown>> };
    const source = payload.items.find((item) => item.id === ctx.artistRequestId || item.id === ctx.venueRequestId);
    expect(source?.status).toBe("RequestSent");
    await route.fulfill({
      response,
      json: {
        items: [{
          ...source,
          status: "Cancelled",
          event_title: ctx.eventTitle,
          event_date: ctx.eventDate,
          offer_id: null,
          booking_id: null,
          slot_id: null,
        }],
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
      await expect(detail.getByRole("heading", { name: ctx.eventTitle })).toBeVisible();
      await expect(detail.getByText("Заявка в архиве")).toBeVisible();
      await expect(detail.getByText("Ответить на этот запрос нельзя")).toBeVisible();
      await expect(detail.getByText("Ответьте на запрос")).toHaveCount(0);
      await expect(detail.getByText("Предложения отправляет менеджер")).toHaveCount(0);
      await expect(detail.getByRole("button", { name: "Создать предложение" })).toHaveCount(0);
    });
  }
});
