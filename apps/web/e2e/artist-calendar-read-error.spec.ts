import { expect, test } from "@playwright/test";
import { API_BASE, injectSession, postJson, register } from "./helpers";

const ERROR = "Не удалось загрузить календарь. Повторите загрузку.";

test("artist calendar distinguishes a failed read from empty slots and retries without mutations", async ({ page, request }) => {
  const suffix = Date.now();
  const user = await register(request, `calendar-read-${suffix}@booker.test`, "Calendar read owner");
  const org = await postJson<{ id: string }>(request, "/orgs", user.token, {
    name: `Calendar read ${suffix}`, kind: "artist",
  });
  const artist = await postJson<{ id: string }>(request, "/artists", user.token, {
    organization_id: org.id, name: "Calendar read artist", category: "dj", city: "Москва",
  }, org.id);
  const startsAt = new Date(Date.now() + 7 * 86_400_000);
  await postJson(request, "/slots", user.token, {
    resource_type: "artist", resource_id: artist.id, starts_at: startsAt.toISOString(),
    ends_at: new Date(startsAt.getTime() + 3_600_000).toISOString(),
  }, org.id);
  await injectSession(page, user.token, org.id);
  let failedReads = 0;
  let mutations = 0;
  let fail = true;
  const artistPath = `/artists/${artist.id}`;
  page.on("request", (req) => {
    if (new URL(req.url()).origin === new URL(API_BASE).origin &&
      new URL(req.url()).pathname.startsWith("/slots") && req.method() !== "GET") mutations++;
  });
  await page.route(`**${artistPath}`, async (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    if (fail) {
      failedReads++;
      return route.fulfill({ status: 503, json: { detail: "private upstream calendar error" } });
    }
    await route.fallback();
  });

  await page.goto("/cabinet/performer/calendar");
  const calendar = page.getByTestId("performer-calendar-overview");
  await expect(calendar.getByRole("alert")).toBeVisible({ timeout: 20_000 });
  await expect(calendar.locator(".workspace-calendar-summary span").filter({ hasText: "Открытых слотов" }).locator("strong")).toHaveText("—");
  await expect(calendar.getByRole("alert")).toHaveText(ERROR);
  await expect(calendar.getByText("Подтверждённых дат 0")).toBeVisible();
  await expect(calendar.getByTestId("performer-open-slot-actions")).toHaveCount(0);
  expect(failedReads).toBeGreaterThan(0);
  const restored = page.waitForResponse(response => response.url() === `${API_BASE}${artistPath}` && response.request().method() === "GET");
  fail = false;
  await calendar.getByRole("button", { name: "Повторить загрузку календаря" }).click();
  expect((await restored).status()).toBe(200);
  await expect(calendar.getByRole("alert")).toHaveCount(0);
  await expect(calendar.locator(".workspace-calendar-summary span").filter({ hasText: "Открытых слотов" }).locator("strong")).toHaveText("1");
  await expect(calendar.getByRole("button", { name: "Удалить", exact: true })).toBeVisible();
  await expect(calendar.getByText("Подтверждённых дат 0")).toBeVisible();

  fail = true;
  await page.goto("/cabinet/performer");
  const compact = page.getByRole("region", { name: "Открытые слоты" });
  await expect(compact.getByRole("alert")).toHaveText(ERROR);
  await expect(compact.getByText("Пока нет открытых дат.")).toHaveCount(0);
  fail = false;
  await compact.getByRole("button", { name: "Повторить загрузку календаря" }).click();
  await expect(compact.getByRole("alert")).toHaveCount(0);
  await expect(compact.locator(".workspace-open-dates a").first()).toBeVisible();
  expect(mutations).toBe(0);
});
