import { expect, test } from "@playwright/test";
import { API_BASE, DEMO_ACCOUNTS, fetchMe, login } from "./helpers";

test("valid compare selection survives read failure and retries without changing candidates", async ({ page, request }) => {
  const api = new URL(API_BASE);
  if (process.env.BOOKER_RUNTIME_ENV !== "test" || process.env.BOOKER_ALLOW_DEMO_SEED !== "1" ||
      !process.env.BOOKER_DATABASE_URL?.startsWith("sqlite:////tmp/") ||
      api.protocol !== "http:" || api.hostname !== "127.0.0.1" || api.port === "8000") {
    throw new Error("Compare retry requires isolated synthetic test SQLite");
  }
  const artist = await login(request, DEMO_ACCOUNTS.artist);
  const org = (await fetchMe(request, artist.token)).organizations.find((item) => item.kind === "artist");
  if (!org || !artist.artist_id) throw new Error("Missing synthetic artist fixture");
  const headers = { Authorization: `Bearer ${artist.token}`, "X-Booker-Org": org.id };
  const profile = await request.post(`${API_BASE}/artists`, {
    headers, data: { organization_id: org.id, name: "Synthetic Compare Retry", category: "dj", city: "Москва" },
  });
  expect(profile.ok()).toBe(true);
  const second = (await profile.json()).id as string;
  const start = Date.now() + 14 * 86_400_000;
  expect((await request.post(`${API_BASE}/slots`, {
    headers, data: { resource_type: "artist", resource_id: second,
      starts_at: new Date(start).toISOString(), ends_at: new Date(start + 4 * 3_600_000).toISOString() },
  })).ok()).toBe(true);
  for (const amount of [65000, 45000]) {
    expect((await request.post(`${API_BASE}/artists/${second}/tariffs`, {
      headers, data: { title: `Synthetic tariff ${amount}`, honorarium_rub: amount },
    })).ok()).toBe(true);
  }
  const admin = await login(request, DEMO_ACCOUNTS.admin);
  expect((await request.post(`${API_BASE}/admin/verifications`, {
    headers: { Authorization: `Bearer ${admin.token}` },
    data: { target_type: "artist", target_id: second, approve: true, notes: "Synthetic compare fixture" },
  })).ok()).toBe(true);
  expect((await request.put(`${API_BASE}/artists/${second}/publication-evidence`, {
    headers, data: { media_url: "/design/puzzle-dj.png", media_source_url: "/design/puzzle-dj.png",
      media_rights_status: "owned", rights_attested: true,
      calendar_confirmed_through: new Date(Date.now() + 90 * 86_400_000).toISOString() },
  })).ok()).toBe(true);
  expect((await request.put(`${API_BASE}/artists/${second}/publication`, {
    headers, data: { enabled: true, state_version: 0 },
  })).ok()).toBe(true);
  const ids = [artist.artist_id, second].join(",");
  const initial = await request.get(`${API_BASE}/compare?${new URLSearchParams({ target_type: "artist", ids })}`);
  expect(initial.status()).toBe(200);
  const { columns, detail_fields } = await initial.json();
  expect(detail_fields).toEqual(["formats", "travel_ok", "review_count"]);
  expect(columns.map((column: { id: string }) => column.id)).toEqual(ids.split(","));
  expect(columns[1].honorarium_hint).toBe("от 45 000 ₽");
  const selection = new URLSearchParams({ type: "artist", ids });
  let allowRead = false;
  let forceInvalid = false;
  const observed: string[] = [];
  await page.route((url) => url.origin === api.origin && url.pathname === "/compare", async (route) => {
    if (route.request().method() === "GET") {
      observed.push(new URL(route.request().url()).searchParams.get("ids") || "");
      if (!allowRead || forceInvalid) {
        await route.fulfill({ status: forceInvalid ? 400 : 503, json: { detail: "synthetic failure" },
          headers: { "Access-Control-Allow-Origin": new URL(page.url()).origin } });
        return;
      }
    }
    await route.continue();
  });
  const failed = page.waitForResponse((response) => new URL(response.url()).origin === api.origin &&
    new URL(response.url()).pathname === "/compare" && response.status() === 503);
  await page.goto(`/compare?${selection}`);
  await failed;
  await expect(page.getByRole("alert").filter({ hasText: "Сервис временно недоступен" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Кого сравним?" })).toHaveCount(0);
  const retry = page.getByRole("button", { name: "Повторить загрузку сравнения" });
  await expect(retry).toBeVisible();
  allowRead = true;
  const recovered = page.waitForResponse((response) => new URL(response.url()).origin === api.origin &&
    new URL(response.url()).pathname === "/compare" && response.status() === 200);
  await retry.click();
  await recovered;
  const table = page.getByRole("table");
  await expect(table.getByRole("columnheader").filter({ hasText: "DJ Nova" })).toBeVisible();
  await expect(table.getByRole("columnheader").filter({ hasText: "Synthetic Compare Retry" })).toBeVisible();
  await expect(table.locator(".compare-price-cell").nth(1)).toHaveText("от 45 000 ₽");
  await expect(table.getByRole("rowheader", { name: "Отзывы" })).toHaveCount(1);
  await expect(table.getByRole("rowheader", { name: "Выезд" })).toBeVisible();
  await expect(page.getByText(/Цена — предварительный ориентир/)).toBeVisible();
  await expect(page).toHaveURL((url) => url.searchParams.get("ids") === ids && url.searchParams.get("type") === "artist");
  expect(new Set(observed)).toEqual(new Set([ids]));

  forceInvalid = true;
  await page.reload();
  await expect(page.getByRole("heading", { name: "Кого сравним?" })).toBeVisible();
  await expect(retry).toHaveCount(0);
  await page.goto(`/compare?type=artist&ids=${artist.artist_id}`);
  await expect(page.getByRole("heading", { name: "Кого сравним?" })).toBeVisible();
  await expect(retry).toHaveCount(0);
});
