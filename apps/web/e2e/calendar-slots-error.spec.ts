import { expect, test, type APIRequestContext } from "@playwright/test";
import { API_BASE, injectSession, postJson, register } from "./helpers";

async function calendarOwner(request: APIRequestContext) {
  const suffix = Date.now();
  const user = await register(request, `calendar-audit-${suffix}@booker.test`, "Calendar owner");
  const org = await postJson<{ id: string }>(request, "/orgs", user.token, {
    name: `Calendar audit ${suffix}`, kind: "artist",
  });
  const artist = await postJson<{ id: string }>(request, "/artists", user.token, {
    organization_id: org.id, name: "Calendar test artist", category: "dj", city: "Москва",
  }, org.id);
  return { user, org, artist };
}

test("calendar batch separates confirmed openings, actual overlaps and API failures without retries", async ({ page, request }) => {
  const { user, org, artist } = await calendarOwner(request);
  await injectSession(page, user.token, org.id);
  let attempts = 0;
  const responses: number[] = [];
  const requestedWindows: string[] = [];
  await page.route((url) => new URL(url).pathname === "/slots" && new URL(url).origin === new URL(API_BASE).origin, async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    const body = route.request().postDataJSON();
    expect(body.resource_id).toBe(artist.id);
    requestedWindows.push(body.starts_at);
    attempts += 1;
    if (attempts === 1) return route.fulfill({ status: 503, json: { detail: "private upstream failure" } });
    if (attempts === 2) return route.fulfill({ status: 403, json: { detail: "Нет доступа" } });
    if (attempts === 3) {
      // Seed the exact same test window so the browser receives the actual API overlap response.
      await postJson(request, "/slots", user.token, body, org.id);
    }
    await route.fallback();
  });
  page.on("response", (response) => {
    if (response.url() === `${API_BASE}/slots` && response.request().method() === "POST") responses.push(response.status());
  });
  await page.goto("/cabinet/performer/calendar");
  await page.locator("#calendar-manage > summary").click();
  const widget = page.locator("#calendar-manage").getByRole("region", { name: "Свободные слоты" });
  await expect(widget.getByText("Календарь: Calendar test artist", { exact: true })).toBeVisible({ timeout: 20_000 });
  await widget.getByRole("combobox", { name: /Ближайшие вечера/ }).selectOption("7");
  const submit = widget.getByRole("button", { name: "Открыть свободные слоты" });
  await submit.click();
  await expect(widget.getByText(/Открыто свободных вечеров: 4/)).toBeVisible({ timeout: 20_000 });
  await expect(widget.getByText(/пересечение слотов: 1 · не подтверждено: 2/)).toBeVisible();
  await expect(widget.getByRole("alert")).toHaveText(/Проверьте календарь перед повторной попыткой/);
  await expect(widget.getByText("private upstream failure")).toHaveCount(0);
  await expect(submit).toBeEnabled();
  expect(attempts).toBe(7);
  expect(new Set(requestedWindows).size).toBe(7);
  expect(responses).toEqual([503, 403, 409, 200, 200, 200, 200]);
});

test("calendar target fetch failure is not an absent catalog profile and is retryable", async ({ page, request }) => {
  const { user, org } = await calendarOwner(request);
  await injectSession(page, user.token, org.id);
  let first = true;
  let fail = true;
  const path = `/organizations/${org.id}/calendar-targets`;
  await page.route(`**${path}`, async (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    // The parent cabinet's initial GET is real; only subsequent widget requests fail.
    if (first) { first = false; return route.fallback(); }
    if (fail) return route.fulfill({ status: 503, json: { detail: "private target error" } });
    await route.fallback();
  });
  await page.goto("/cabinet/performer/calendar");
  await page.locator("#calendar-manage > summary").click();
  const widget = page.locator("#calendar-manage").getByRole("region", { name: "Свободные слоты" });
  await expect(widget.getByRole("alert")).toHaveText(/Не удалось загрузить календари/);
  await expect(widget.getByRole("button", { name: "Создать профиль в каталоге" })).toHaveCount(0);
  await expect(widget.getByText("private target error")).toHaveCount(0);
  fail = false;
  await widget.getByRole("button", { name: "Повторить загрузку" }).click();
  await expect(widget.getByText("Календарь: Calendar test artist", { exact: true })).toBeVisible();
  await expect(widget.getByRole("alert")).toHaveCount(0);
});
