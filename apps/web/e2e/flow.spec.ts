import { expect, test } from "@playwright/test";
import { API_BASE, apiHealth, injectSession, seedRequestAwaitingOffer, seedCrossRoleEvent, DEMO_ACCOUNTS, fetchMe, login, postJson, register } from "./helpers";

test("главная: бренд и поиск", async ({ page }) => {
  await page.goto("/");
  await expect(page).toHaveTitle(/Букер/);
  await expect(page.getByRole("heading", { name: "BUKER", level: 1, exact: true })).toBeVisible();
  await page.getByRole("navigation", { name: "Основная навигация" })
    .getByRole("link", { name: "Артисты", exact: true }).click();
  await expect(page).toHaveURL(/\/search\?kind=artist$/);
  await expect(page.getByRole("heading", { name: /Найдите тех/ })).toBeVisible();
});

test("юридический пакет опубликован как черновик", async ({ page }) => {
  await page.goto("/legal/offer");
  await expect(
    page.getByRole("heading", { name: "Публичная оферта цифровых услуг Букер" }),
  ).toBeVisible();
  await expect(page.getByText("не является исполнителем выступления", { exact: false })).toBeVisible();
  await expect(page.getByText(/Не оферта.*письменно не утвердят документ/)).toBeVisible();
  await expect(page.getByText(/согласование активной версии обеими сторонами/)).toBeVisible();
  await expect(page.getByText(/Подтверждение одной стороны сделку не закрывает/)).toBeVisible();
});

test("заявка → оффер: API seed, artist cabinet, Deal Room", async ({ page, request }) => {
  test.skip(!(await apiHealth(request)), `API недоступен (${API_BASE})`);

  const ctx = await seedRequestAwaitingOffer(request);
  await injectSession(page, ctx.ownerToken, ctx.artistOrgId);

  await page.goto("/cabinet");
  await expect(page.getByRole("heading", { name: "Новые заявки" })).toBeVisible();
  await expect(page.getByText(ctx.eventTitle)).toBeVisible();
  await page.getByRole("article").filter({ hasText: ctx.eventTitle })
    .getByRole("link", { name: "Ответить на заявку" }).click();
  await page.getByRole("list", { name: "Выбор заявки" })
    .getByRole("button", { name: new RegExp(ctx.eventTitle) }).click();
  const detail = page.getByTestId("performer-requests-inbox");
  await expect(detail.getByRole("heading", { name: ctx.eventTitle })).toBeVisible();
  await detail.getByRole("button", { name: "Создать предложение" }).click();

  await expect(page).toHaveURL(/\/deals\//, { timeout: 15_000 });
  await expect(page.getByRole("tab", { name: "Чат" })).toBeVisible();
  await expect(page.getByRole("tab", { name: "Условия" })).toBeVisible();
});

test("артист сохраняет сумму и повторяет отправку оффера после 503", async ({ page, request }) => {
  test.skip(!(await apiHealth(request)), `API недоступен (${API_BASE})`);
  await page.setViewportSize({ width: 390, height: 844 });
  const seed = await seedRequestAwaitingOffer(request);
  await injectSession(page, seed.ownerToken, seed.artistOrgId);
  const endpoint = `/requests/${seed.requestId}/offers`;
  let intercepted = false;
  await page.route(`**${endpoint}`, async (route) => {
    if (intercepted || route.request().method() !== "POST") return route.fallback();
    intercepted = true;
    await route.fulfill({ status: 503, json: { detail: "private upstream detail" } });
  });

  await page.goto("/cabinet/performer/requests");
  await page.getByRole("list", { name: "Выбор заявки" })
    .getByRole("button", { name: new RegExp(seed.eventTitle) }).click();
  const inbox = page.getByTestId("performer-requests-inbox");
  const amount = inbox.getByRole("spinbutton", { name: /Сумма вашего предложения/ });
  const send = inbox.getByRole("button", { name: "Создать предложение" });
  await amount.fill("43210");
  const failed = page.waitForResponse((response) =>
    response.url().endsWith(endpoint) && response.request().method() === "POST");
  await send.click();
  expect((await failed).status()).toBe(503);
  await expect(inbox.getByRole("heading", { name: seed.eventTitle })).toBeVisible();
  await expect(inbox.getByRole("alert")).toHaveText("Не удалось создать предложение. Попробуйте ещё раз.");
  await expect(amount).toHaveValue("43210");
  await expect(send).toBeEnabled();

  const retried = page.waitForResponse((response) =>
    response.url().endsWith(endpoint) && response.request().method() === "POST");
  await send.click();
  const response = await retried;
  expect(response.ok()).toBeTruthy();
  expect(response.request().postDataJSON().honorarium_rub).toBe(43210);
  await expect(page).toHaveURL(/\/deals\/[^/]+$/);
  const bookingId = new URL(page.url()).pathname.split("/").pop();
  const bookings = await request.get(`${API_BASE}/bookings?organization_id=${seed.artistOrgId}`, {
    headers: { Authorization: `Bearer ${seed.ownerToken}` },
  });
  expect(bookings.ok()).toBeTruthy();
  const { items } = await bookings.json() as { items: { id: string; event_title: string }[] };
  expect(items.filter((item) => item.event_title === seed.eventTitle).map((item) => item.id))
    .toEqual([bookingId]);
  const deal = await request.get(`${API_BASE}/deal-room/${bookingId}`, {
    headers: { Authorization: `Bearer ${seed.ownerToken}` },
  });
  expect(deal.ok()).toBeTruthy();
  expect((await deal.json()).quote.honorarium_rub).toBe(43210);
  await expect(page.getByRole("tab", { name: "Условия" })).toBeVisible();
});

test("площадка сохраняет сумму и повторяет отправку оффера после 503", async ({ page, request }) => {
  test.skip(!(await apiHealth(request)), `API недоступен (${API_BASE})`);
  await page.setViewportSize({ width: 390, height: 844 });
  const seed = await seedCrossRoleEvent(request);
  await injectSession(page, seed.venue.token, seed.venue.orgId);
  const endpoint = `/requests/${seed.venueRequestId}/offers`;
  let intercepted = false;
  await page.route(`**${endpoint}`, async (route) => {
    if (intercepted || route.request().method() !== "POST") return route.fallback();
    intercepted = true;
    await route.fulfill({ status: 503, json: { detail: "private upstream detail" } });
  });

  await page.goto("/cabinet/venue/requests");
  await page.getByRole("list", { name: "Выбор заявки" })
    .getByRole("button", { name: new RegExp(seed.eventTitle) }).click();
  const inbox = page.getByTestId("performer-requests-inbox");
  const amount = inbox.getByRole("spinbutton", { name: /Сумма вашего предложения/ });
  const send = inbox.getByRole("button", { name: "Создать предложение" });
  await amount.fill("87654");
  const failed = page.waitForResponse((response) =>
    response.url().endsWith(endpoint) && response.request().method() === "POST");
  await send.click();
  expect((await failed).status()).toBe(503);
  await expect(inbox).toBeVisible();
  await expect(inbox.getByRole("alert")).toHaveText("Не удалось создать предложение. Попробуйте ещё раз.");
  await expect(inbox.getByText("private upstream detail")).toHaveCount(0);
  await expect(amount).toHaveValue("87654");
  await expect(send).toBeEnabled();

  const retried = page.waitForResponse((response) =>
    response.url().endsWith(endpoint) && response.request().method() === "POST");
  await send.click();
  const response = await retried;
  expect(response.ok()).toBeTruthy();
  expect(response.request().postDataJSON().honorarium_rub).toBe(87654);
  await expect(page).toHaveURL(/\/deals\/[^/]+$/);
  const bookingId = new URL(page.url()).pathname.split("/").pop();
  const deals = await request.get(`${API_BASE}/deal-room/${bookingId}`, {
    headers: { Authorization: `Bearer ${seed.venue.token}` },
  });
  expect(deals.ok()).toBeTruthy();
  expect((await deals.json()).quote.honorarium_rub).toBe(87654);
  const bookings = await request.get(`${API_BASE}/bookings?organization_id=${seed.venue.orgId}`, {
    headers: { Authorization: `Bearer ${seed.venue.token}` },
  });
  expect(bookings.ok()).toBeTruthy();
  const { items } = await bookings.json() as { items: { id: string; event_title: string }[] };
  expect(items.filter((item) => item.event_title === seed.eventTitle).map((item) => item.id))
    .toEqual([bookingId]);
});

test("студия события и каталог доступны", async ({ page }) => {
  await page.goto("/events/new");
  await expect(page.getByRole("navigation", { name: "Части события" })).toBeVisible();
  await page.goto("/search");
  await expect(page.getByRole("heading", {
    level: 1,
    name: /Найдите тех,\s*кто нужен именно вам/,
  })).toBeVisible();
  await expect(page.getByRole("form", { name: "Быстрый поиск" })).toBeVisible();
});

test("каталог артиста → заявка из профиля → кабинет артиста", async ({ page, browser, request }) => {
  test.skip(!(await apiHealth(request)), `API недоступен (${API_BASE})`);

  const customer = await register(request, `catalog-${crypto.randomUUID()}@booker.test`, "E2E Каталог");
  const customerOrg = await postJson<{ id: string }>(request, "/orgs", customer.token, {
    name: "E2E Заказчик каталога",
    kind: "customer",
  });
  const artist = await login(request, DEMO_ACCOUNTS.artist);
  const artistOrg = (await fetchMe(request, artist.token)).organizations.find((org) => org.kind === "artist");
  if (!artistOrg || !artist.artist_id) throw new Error("Missing published DJ Nova fixture");

  const startsAt = new Date(Date.now() + 42 * 86_400_000);
  startsAt.setUTCHours(4, 13, 0, 0);
  const slot = await postJson<{ id: string }>(request, "/slots", artist.token, {
    resource_type: "artist",
    resource_id: artist.artist_id,
    starts_at: startsAt.toISOString(),
    ends_at: new Date(startsAt.getTime() + 3_600_000).toISOString(),
  }, artistOrg.id);

  const title = `E2E Каталог ${crypto.randomUUID()}`;
  const event = await postJson<{ id: string }>(request, "/events", customer.token, {
    organization_id: customerOrg.id, title, event_date: startsAt.toISOString(), guest_count: 50,
  });

  await injectSession(page, customer.token, customerOrg.id);
  await page.goto("/search?kind=artist&category=dj");
  await page.getByRole("link", { name: "Открыть профиль: DJ Nova", exact: true }).click();
  await expect(page.getByRole("heading", { name: "DJ Nova", level: 1 })).toBeVisible();
  await page.getByRole("button", { name: /04:13/ }).click();

  await page.getByRole("combobox", { name: "Событие" }).selectOption(event.id);
  const [response] = await Promise.all([
    page.waitForResponse((res) => new URL(res.url()).pathname === "/quick-request" &&
      res.request().method() === "POST"),
    page.getByRole("region", { name: "Пригласить на событие" })
      .getByRole("button", { name: "Запросить предложение" }).click(),
  ]);
  expect(response.ok()).toBeTruthy();
  expect(response.request().postDataJSON()).toMatchObject({ artist_id: artist.artist_id, slot_id: slot.id });
  const created = await response.json() as { event_id: string; request_id: string };
  expect(created.event_id).toBe(event.id);
  expect(created.request_id).toBeTruthy();
  await expect(page).toHaveURL(new URL(`/events/${created.event_id}`, page.url()).href);

  const artistContext = await browser.newContext();
  try {
    const artistPage = await artistContext.newPage();
    await injectSession(artistPage, artist.token, artistOrg.id);
    const [inbox] = await Promise.all([
      artistPage.waitForResponse((res) => {
        const url = new URL(res.url());
        return url.pathname === "/requests" && url.searchParams.get("organization_id") === artistOrg.id &&
          res.request().method() === "GET";
      }),
      artistPage.goto(new URL("/cabinet/performer/requests", page.url()).href),
    ]);
    expect(inbox.ok()).toBeTruthy();
    const { items } = await inbox.json() as { items: { id: string; event_title: string }[] };
    expect(items.filter((item) => item.event_title === title)).toEqual([
      expect.objectContaining({ id: created.request_id, event_title: title }),
    ]);
    await expect(artistPage.getByRole("list", { name: "Выбор заявки" })
      .getByRole("button", { name: new RegExp(title) })).toBeVisible();
  } finally {
    await artistContext.close();
  }
});
