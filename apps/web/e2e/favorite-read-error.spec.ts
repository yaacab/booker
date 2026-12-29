import { expect, test } from "@playwright/test";
import { API_BASE, DEMO_ACCOUNTS, fetchMe, injectSession, login } from "./helpers";

test("favorite membership stays unknown after a failed read and recovers on retry", async ({ page, request }) => {
  // This scenario creates one synthetic favorite; never use a shared or live DB.
  const api = new URL(API_BASE);
  if (process.env.BOOKER_RUNTIME_ENV !== "test" || process.env.BOOKER_ALLOW_DEMO_SEED !== "1" ||
      !process.env.BOOKER_DATABASE_URL?.startsWith("sqlite:////tmp/") ||
      api.protocol !== "http:" || api.hostname !== "127.0.0.1" || api.port === "8000") {
    throw new Error("Favorite retry requires isolated synthetic test SQLite");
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
  const favoriteId = (await created.json()).id as string;
  await injectSession(page, customer.token, org.id);
  let allowRead = false;
  const mutations: string[] = [];
  await page.route(/\/favorites(?:\/[^?]+)?(?:\?.*)?$/, async (route) => {
    const method = route.request().method();
    if (method === "GET" && !allowRead) {
      await route.fulfill({ status: 503, json: { detail: "synthetic failure" },
        headers: { "Access-Control-Allow-Origin": new URL(page.url()).origin } });
    } else {
      if (method !== "GET" && method !== "OPTIONS") mutations.push(method);
      await route.continue();
    }
  });
  const failedRead = page.waitForResponse((response) => response.request().method() === "GET" &&
    new URL(response.url()).pathname.endsWith("/favorites") && response.status() === 503);
  await page.goto(`/artists/${artist.artist_id}`);
  await failedRead;
  const retry = page.getByRole("button", { name: "Повторить загрузку избранного" });
  await expect(retry).toBeVisible();
  await expect(retry).not.toHaveAttribute("aria-pressed", /.+/);
  await expect(page.getByRole("button", { name: "Добавить в избранное" })).toHaveCount(0);
  expect(mutations).toEqual([]);

  allowRead = true;
  await retry.click();
  const remove = page.getByRole("button", { name: "Убрать из избранного" });
  await expect(remove).toHaveAttribute("aria-pressed", "true");
  expect(mutations).toEqual([]);
  const response = page.waitForResponse((result) => result.request().method() === "DELETE" &&
    new URL(result.url()).pathname.endsWith(`/favorites/${favoriteId}`));
  await remove.click();
  expect((await response).status()).toBe(204);
  await expect(page.getByRole("button", { name: "Добавить в избранное" })).toHaveAttribute("aria-pressed", "false");
  expect(mutations).toEqual(["DELETE"]);
});
