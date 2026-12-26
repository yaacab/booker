import { expect, test } from "@playwright/test";
import { API_BASE, DEMO_ACCOUNTS, fetchMe, injectSession, login } from "./helpers";

test("messages inbox reports a failed read and retries the same organization", async ({ page, request }) => {
  const api = new URL(API_BASE);
  if (process.env.BOOKER_RUNTIME_ENV !== "test" || process.env.BOOKER_ALLOW_DEMO_SEED !== "1" ||
      !process.env.BOOKER_DATABASE_URL?.startsWith("sqlite:////tmp/") ||
      api.protocol !== "http:" || api.hostname !== "127.0.0.1" || api.port === "8000") {
    throw new Error("Messages retry requires isolated synthetic test SQLite");
  }
  const customer = await login(request, DEMO_ACCOUNTS.customer);
  const org = (await fetchMe(request, customer.token)).organizations.find((item) => item.kind === "customer");
  if (!org) throw new Error("Missing synthetic customer fixture");
  const initial = await request.get(`${API_BASE}/messages/inbox`, {
    headers: { Authorization: `Bearer ${customer.token}`, "X-Booker-Org": org.id },
  });
  expect(initial.status()).toBe(200);
  const expectedItems = ((await initial.json()) as { items: { event_title: string }[] }).items;
  await injectSession(page, customer.token, org.id);
  let allowRead = false;
  const orgs: (string | undefined)[] = [];
  await page.route(/\/messages\/inbox(?:\?.*)?$/, async (route) => {
    if (route.request().method() === "GET") {
      orgs.push(route.request().headers()["x-booker-org"]);
      if (!allowRead) {
        await route.fulfill({ status: 503, json: { detail: "synthetic failure" },
          headers: { "Access-Control-Allow-Origin": new URL(page.url()).origin } });
        return;
      }
    }
    await route.continue();
  });
  const failed = page.waitForResponse((response) => response.request().method() === "GET" &&
    new URL(response.url()).pathname.endsWith("/messages/inbox") && response.status() === 503);
  await page.goto("/cabinet/customer/messages");
  await failed;
  const alert = page.getByRole("alert").filter({ hasText: "Сервис временно недоступен" });
  await expect(alert).toContainText("Сервис временно недоступен");
  await expect(page.getByRole("heading", { name: "Пока тихо" })).toHaveCount(0);
  const retry = page.getByRole("button", { name: "Повторить загрузку сообщений" });
  await expect(retry).toBeVisible();
  allowRead = true;
  const recovered = page.waitForResponse((response) => response.request().method() === "GET" &&
    new URL(response.url()).pathname.endsWith("/messages/inbox") && response.status() === 200);
  await retry.click();
  await recovered;
  await expect(alert).toHaveCount(0);
  await expect(page.locator(".inbox-row")).toHaveCount(expectedItems.length);
  if (expectedItems.length === 0) {
    await expect(page.getByRole("heading", { name: "Пока тихо" })).toBeVisible();
  } else {
    for (const [index, item] of expectedItems.entries()) {
      await expect(page.locator(".inbox-row").nth(index).getByRole("heading")).toHaveText(item.event_title || "Сделка");
    }
  }
  expect(orgs.length).toBeGreaterThanOrEqual(2);
  expect(new Set(orgs)).toEqual(new Set([org.id]));
});
