import { expect, test } from "@playwright/test";
import { API_BASE, DEMO_ACCOUNTS, fetchMe, injectSession, login } from "./helpers";

test("favorites list shows no false counts on failed read and recovers without mutation", async ({ page, request }) => {
  const api = new URL(API_BASE);
  if (process.env.BOOKER_RUNTIME_ENV !== "test" || process.env.BOOKER_ALLOW_DEMO_SEED !== "1" ||
      !process.env.BOOKER_DATABASE_URL?.startsWith("sqlite:////tmp/") ||
      api.protocol !== "http:" || api.hostname !== "127.0.0.1" || api.port === "8000") {
    throw new Error("Favorites retry requires isolated synthetic test SQLite");
  }
  const customer = await login(request, DEMO_ACCOUNTS.customer);
  const artist = await login(request, DEMO_ACCOUNTS.artist);
  const org = (await fetchMe(request, customer.token)).organizations.find((item) => item.kind === "customer");
  if (!org || !artist.artist_id) throw new Error("Missing synthetic customer or artist fixture");
  const headers = { Authorization: `Bearer ${customer.token}`, "X-Booker-Org": org.id };
  const created = await request.post(`${API_BASE}/favorites`, {
    headers, data: { target_type: "artist", target_id: artist.artist_id },
  });
  expect(created.status()).toBe(201);
  const initial = await request.get(`${API_BASE}/favorites`, { headers });
  expect(initial.status()).toBe(200);
  const expectedItems = ((await initial.json()) as { items: { target_id: string; target_type: string }[] }).items;
  expect(expectedItems.some((item) => item.target_id === artist.artist_id)).toBe(true);
  await injectSession(page, customer.token, org.id);
  let allowRead = false;
  const mutations: string[] = [];
  const readOrgs: (string | undefined)[] = [];
  await page.route((url) => url.origin === api.origin && /^\/favorites(?:\/[^/]+)?$/.test(url.pathname), async (route) => {
    const method = route.request().method();
    if (method === "GET") {
      readOrgs.push(route.request().headers()["x-booker-org"]);
      if (!allowRead) {
        await route.fulfill({ status: 503, json: { detail: "synthetic failure" },
          headers: { "Access-Control-Allow-Origin": new URL(page.url()).origin } });
        return;
      }
    } else if (method !== "OPTIONS") mutations.push(method);
    await route.continue();
  });
  const failed = page.waitForResponse((response) => response.request().method() === "GET" &&
    response.url() === `${API_BASE}/favorites` && response.status() === 503);
  await page.goto("/cabinet/customer/favorites");
  await failed;
  const alert = page.getByRole("alert").filter({ hasText: "Сервис временно недоступен" });
  await expect(alert).toBeVisible();
  await expect(page.getByRole("group", { name: "Тип избранного" })).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Здесь будут ваши любимые" })).toHaveCount(0);
  const retry = page.getByRole("button", { name: "Повторить загрузку избранного" });
  await expect(retry).toBeVisible();
  expect(mutations).toEqual([]);

  allowRead = true;
  const recovered = page.waitForResponse((response) => response.request().method() === "GET" &&
    response.url() === `${API_BASE}/favorites` && response.status() === 200);
  await retry.click();
  await recovered;
  await expect(alert).toHaveCount(0);
  await expect(page.getByRole("group", { name: "Тип избранного" })).toBeVisible();
  const expectedArtists = expectedItems.filter((item) => item.target_type === "artist").length;
  await expect(page.locator(".saved-profile-card")).toHaveCount(expectedArtists);
  await expect(page.getByRole("link", { name: "Открыть профиль: DJ Nova", exact: true })).toBeVisible();
  await page.getByRole("checkbox", { name: "Режим сравнения" }).check();
  await page.getByRole("checkbox", { name: "Сравнить: DJ Nova" }).check();
  await expect(page.getByRole("checkbox", { name: "Сравнить: DJ Nova" })).toBeChecked();
  await expect(page.getByRole("status").filter({ hasText: "Выбрано: 1" })).toBeVisible();
  expect(mutations).toEqual([]);
  expect(new Set(readOrgs)).toEqual(new Set([org.id]));
});
