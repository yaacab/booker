import { expect, test } from "@playwright/test";
import { API_BASE, apiHealth, getJson, injectSession, postJson, register } from "./helpers";

test("recovered event detail retries failed reads without resending existing requests", async ({ page, request }) => {
  test.setTimeout(60_000);
  test.skip(!(await apiHealth(request)), "API недоступен");
  const customer = await register(request, `e2e-event-read-${Date.now()}@booker.test`, "E2E Заказчик");
  const org = await postJson<{ id: string }>(request, "/orgs", customer.token, {
    name: "E2E Событие", kind: "customer",
  });
  const catalog = await getJson<{ items: { id: string; name: string }[] }>(
    request, "/catalog/search?city=Москва&category=dj", customer.token, org.id,
  );
  const artist = catalog.items.find(item => item.name === "DJ Nova")!;
  expect(artist).toBeTruthy();
  const title = "E2E Восстановленное событие";
  const date = new Date(Date.now() + 35 * 86400_000).toISOString();
  const created = await postJson<{ id: string; requirements: { id: string; category_code: string }[] }>(
    request, "/events", customer.token, {
      organization_id: org.id, title, city: "Москва", event_date: date, guest_count: 80,
      requirements: [{ category_code: "dj", qty: 1 }, { category_code: "host", qty: 1 }],
    }, org.id,
  );
  const djRole = created.requirements.find(item => item.category_code === "dj")!;
  const missingRole = created.requirements.find(item => item.category_code === "host")!;
  expect(djRole).toBeTruthy(); expect(missingRole).toBeTruthy();
  const existing = await postJson<{ id: string }>(request, `/events/${created.id}/requests`, customer.token, {
    resource_type: "artist", resource_id: artist.id, requirement_id: djRole.id,
  }, org.id);
  const path = `/events/${created.id}`;
  const read = () => getJson<{ requests: { id: string; requirement_id: string }[] }>(request, path, customer.token, org.id);
  expect((await read()).requests).toMatchObject([{ id: existing.id, requirement_id: djRole.id }]);

  let reads = 0, writes = 0;
  let started!: () => void, release!: () => void;
  const retryStarted = new Promise<void>(resolve => { started = resolve; });
  const retryReleased = new Promise<void>(resolve => { release = resolve; });
  await page.route(`${API_BASE}${path}`, async route => {
    if (route.request().method() !== "GET") { writes++; await route.abort(); return; }
    reads++;
    if (reads === 1) {
      await route.fulfill({ status: 503, json: { detail: "Synthetic read failure" } });
    } else {
      started();
      await retryReleased;
      await route.continue();
    }
  });
  page.on("request", req => {
    if (new URL(req.url()).pathname.startsWith("/events") && !["GET", "OPTIONS"].includes(req.method())) writes++;
  });
  await injectSession(page, customer.token, org.id);
  await page.goto(path);
  const main = page.locator("main").filter({ has: page.getByRole("heading", { level: 1 }) });
  const retry = page.getByRole("button", { name: "Повторить загрузку события" });
  const error = page.getByRole("alert").filter({ hasText: "Сервис временно недоступен" });
  // The old page showed the error only as plain text, with no recovery action.
  await expect(page.getByText("Сервис временно недоступен", { exact: false })).toBeVisible({ timeout: 15000 });
  await expect(retry).toBeVisible();
  await expect(error).toBeVisible();
  await expect(main.getByText("Состав пока не указан.", { exact: false })).toBeHidden();

  await retry.click();
  await retryStarted;
  await expect(page.getByRole("status", { name: "Загрузка события" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Команда события" })).toBeHidden();
  release();
  await expect(page.getByRole("heading", { name: title })).toBeVisible();
  const requested = page.locator(".event-team-section .event-role-card").filter({ hasText: "DJ" });
  await expect(requested.getByText("Заявка отправлена", { exact: true })).toBeVisible();
  await expect(page.locator(".event-next-steps").getByText("Следующий шаг: дождитесь предложения артиста")).toBeVisible();
  const missing = page.locator(".event-team-section .event-role-card").filter({ hasText: "Ведущий" });
  const link = missing.getByRole("link", { name: "Найти на эту дату" });
  await expect(link).toBeVisible();
  const query = new URL(await link.getAttribute("href") || "", "http://127.0.0.1").searchParams;
  expect(query.get("event")).toBe(created.id);
  expect(query.get("requirement")).toBe(missingRole.id);
  expect(query.get("category")).toBe("host");
  expect(query.get("date")).toBeTruthy();
  await expect(error).toBeHidden();
  expect(reads).toBe(2);
  expect(writes).toBe(0);
  expect((await read()).requests).toMatchObject([{ id: existing.id, requirement_id: djRole.id }]);

  // A genuine missing event should retain the normal navigation, not a retry loop.
  await page.goto("/events/does-not-exist");
  await expect(page.getByRole("link", { name: "Вернуться в кабинет" })).toBeVisible();
  await expect(retry).toBeHidden();
});
