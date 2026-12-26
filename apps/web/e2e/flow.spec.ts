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

test("гостевая ссылка подборки прекращает показы после отзыва", async ({ page, request }) => {
  test.skip(!(await apiHealth(request)), `API недоступен (${API_BASE})`);
  const suffix = `${Date.now()}-${Math.floor(Math.random() * 1e9)}`;
  const owner = await register(request, `share-owner-${suffix}@booker.test`, "Владелец подборки");
  const outsider = await register(request, `share-outsider-${suffix}@booker.test`, "Гость");
  const ownerOrg = await postJson<{ id: string }>(request, "/orgs", owner.token, {
    name: `E2E подборка ${suffix}`, kind: "customer",
  });
  const outsiderOrg = await postJson<{ id: string }>(request, "/orgs", outsider.token, {
    name: `E2E гость ${suffix}`, kind: "customer",
  });
  const supplier = await register(request, `share-supplier-${suffix}@booker.test`, "Артист подборки");
  const supplierOrg = await postJson<{ id: string }>(request, "/orgs", supplier.token, {
    name: `E2E артисты ${suffix}`, kind: "artist",
  });
  const favoriteIds: string[] = [];
  for (const name of ["Открытый артист Альфа", "Открытый артист Бета"]) {
    const artist = await postJson<{ id: string }>(request, "/artists", supplier.token, {
      organization_id: supplierOrg.id, name: `${name} ${suffix}`, category: "dj",
    }, supplierOrg.id);
    await postJson(request, "/slots", supplier.token, {
      resource_type: "artist", resource_id: artist.id,
      starts_at: new Date(Date.now() + 40 * 86_400_000).toISOString(),
      ends_at: new Date(Date.now() + 40 * 86_400_000 + 4 * 3_600_000).toISOString(),
    }, supplierOrg.id);
    await postJson(request, `/artists/${artist.id}/tariffs`, supplier.token,
      { title: "Выступление", honorarium_rub: 45000 }, supplierOrg.id);
    await postJson(request, "/admin/verifications", (await login(request, DEMO_ACCOUNTS.admin)).token, {
      target_type: "artist", target_id: artist.id, approve: true, notes: "Synthetic share fixture",
    });
    const published = await request.put(`${API_BASE}/artists/${artist.id}/publication-evidence`, {
      headers: { Authorization: `Bearer ${supplier.token}`, "X-Booker-Org": supplierOrg.id, "Content-Type": "application/json" },
      data: { media_url: "/design/puzzle-dj.png", media_source_url: "/design/puzzle-dj.png",
        media_rights_status: "owned", rights_attested: true,
        calendar_confirmed_through: new Date(Date.now() + 90 * 86_400_000).toISOString() },
    });
    expect(published.ok()).toBeTruthy();
    const enabled = await request.put(`${API_BASE}/artists/${artist.id}/publication`, {
      headers: { Authorization: `Bearer ${supplier.token}`, "X-Booker-Org": supplierOrg.id, "Content-Type": "application/json" },
      data: { enabled: true, state_version: 0 },
    });
    expect(enabled.ok(), JSON.stringify((await enabled.json()).detail?.reason_codes)).toBeTruthy();
    const favorite = await postJson<{ id: string }>(request, "/favorites", owner.token, {
      organization_id: ownerOrg.id, target_type: "artist", target_id: artist.id,
    }, ownerOrg.id);
    favoriteIds.push(favorite.id);
  }
  const created = await postJson<{ id: string; token: string }>(request, "/shortlists", owner.token, {
    organization_id: ownerOrg.id, target_type: "artist", title: `E2E гостевая подборка ${suffix}`, favorite_ids: favoriteIds,
  }, ownerOrg.id);
  const sharedUrl = `/s/${created.token}`;
  const cards = page.locator(".shared-profile-card");
  async function loadShare(status: number, first = false) {
    const pending = page.waitForResponse((response) =>
      response.request().method() === "GET" && response.url() === `${API_BASE}/shared/${created.token}`);
    if (first) await page.goto(sharedUrl);
    else await page.reload();
    const response = await pending;
    expect(response.status()).toBe(status);
    expect(response.headers()["cache-control"]).toBe("no-store");
    expect(response.request().headers().authorization).toBeUndefined();
    const payload = await response.json();
    await expect(cards).toHaveCount(status === 200 ? 2 : 0);
    for (const value of [owner.user_id, ownerOrg.id, "Владелец подборки", `E2E подборка ${suffix}`, "share-owner-", "+79000000000"]) {
      expect(JSON.stringify(payload).includes(value)).toBe(false);
      await expect(page.getByText(value, { exact: false })).toHaveCount(0);
    }
  }
  await loadShare(200, true);
  await expect(page.getByRole("heading", { name: new RegExp(`E2E гостевая подборка ${suffix}`) })).toBeVisible();
  for (const name of ["Открытый артист Альфа", "Открытый артист Бета"]) {
    await expect(page.getByRole("heading", { name: new RegExp(`${name} ${suffix}`) })).toBeVisible();
  }

  const outsiderRevoke = await request.post(`${API_BASE}/shortlists/${created.id}/revoke`, {
    headers: { Authorization: `Bearer ${outsider.token}`, "X-Booker-Org": outsiderOrg.id },
  });
  expect(outsiderRevoke.status()).toBe(404);
  await loadShare(200);
  await expect(page.getByRole("heading", { name: new RegExp(`E2E гостевая подборка ${suffix}`) })).toBeVisible();

  const ownerRevoke = await request.post(`${API_BASE}/shortlists/${created.id}/revoke`, {
    headers: { Authorization: `Bearer ${owner.token}`, "X-Booker-Org": ownerOrg.id },
  });
  expect(ownerRevoke.ok()).toBeTruthy();
  await loadShare(404);
  await expect(page.getByRole("heading", { name: "Подборка недоступна" })).toBeVisible();
  await expect(page.getByRole("heading", { name: new RegExp(`Открытый артист .* ${suffix}`) })).toHaveCount(0);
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

test("уведомления: ошибка не выглядит как пустой список, повтор восстанавливает выдачу", async ({ page, request }) => {
  test.setTimeout(60_000);
  test.skip(!(await apiHealth(request)), `API недоступен (${API_BASE})`);
  await page.setViewportSize({ width: 1440, height: 900 });
  const session = await login(request, DEMO_ACCOUNTS.customer);
  const me = await fetchMe(request, session.token);
  const org = me.organizations.find((item) => item.kind === "customer");
  expect(org).toBeDefined();
  await injectSession(page, session.token, org!.id);
  const headers = { "Access-Control-Allow-Origin": new URL(page.url()).origin };
  let attempts = 0;
  let releaseRetry!: () => void;
  const retryResponse = new Promise<void>((resolve) => { releaseRetry = resolve; });
  await page.route("**/notifications", async (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    attempts += 1;
    if (attempts === 1) return route.fulfill({ status: 503, headers, json: { detail: "private upstream detail" } });
    if (attempts === 2) {
      await retryResponse;
      return route.fulfill({ headers, json: { items: [{ id: "notice-e2e", subject: "Тестовое уведомление", body: "Тестовое сообщение" }] } });
    }
    return route.fulfill({ headers, json: { items: [] } });
  });
  const failed = page.waitForResponse((response) => response.url().endsWith("/notifications") && response.status() === 503);
  await page.goto("/faq");
  await failed;
  const trigger = page.getByRole("button", { name: /Уведомления/ });
  await trigger.click();
  const panel = page.getByRole("region", { name: "Уведомления" });
  await expect(panel.getByRole("alert")).toHaveText("Не удалось загрузить уведомления.");
  await expect(panel.getByText("Пока пусто")).toHaveCount(0);
  await expect(panel.getByText("private upstream detail")).toHaveCount(0);
  try {
    const retry = page.waitForRequest((req) => req.url().endsWith("/notifications") && req.method() === "GET");
    await panel.getByRole("button", { name: "Попробовать ещё раз" }).click();
    await retry;
    await expect(panel.getByRole("status")).toHaveText("Загружаем уведомления…");
    await expect(panel).toHaveAttribute("aria-busy", "true");
    await expect(panel.getByText("Пока пусто")).toHaveCount(0);
  } finally {
    releaseRetry();
  }
  await expect(panel.getByText("Тестовое уведомление")).toBeVisible();
  await expect(panel.getByText("Тестовое сообщение")).toBeVisible();
  await expect(trigger).toContainText("1");
  const empty = page.waitForResponse((response) => response.url().endsWith("/notifications") && response.ok());
  await page.goto("/legal/privacy");
  await empty;
  await trigger.click();
  await expect(panel.getByText("Пока пусто")).toBeVisible();
  await expect(panel.getByRole("alert")).toHaveCount(0);
  expect(attempts).toBe(3);
});

test("уведомления доступны и не выходят за границы экрана на 320/390/1440", async ({ page, request }) => {
  test.setTimeout(60_000);
  test.skip(!(await apiHealth(request)), `API недоступен (${API_BASE})`);
  await page.setViewportSize({ width: 1440, height: 900 });
  const session = await login(request, DEMO_ACCOUNTS.customer);
  const me = await fetchMe(request, session.token);
  const org = me.organizations.find((item) => item.kind === "customer");
  expect(org).toBeDefined();
  await injectSession(page, session.token, org!.id);
  const headers = { "Access-Control-Allow-Origin": new URL(page.url()).origin };
  const item = { id: "notice-mobile-e2e", subject: "Тестовое уведомление", body: "Тестовое сообщение" };
  let failNext = false;
  await page.route("**/notifications", async (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    if (failNext) {
      failNext = false;
      return route.fulfill({ status: 503, headers, json: { detail: "private upstream detail" } });
    }
    return route.fulfill({ headers, json: { items: [item] } });
  });
  const loaded = page.waitForResponse((response) => response.url().endsWith("/notifications") && response.ok());
  await page.goto("/faq");
  await loaded;
  await expect(page.getByRole("button", { name: /Уведомления/ })).toBeVisible();
  for (const width of [1440, 390, 320]) {
    await page.setViewportSize({ width, height: width === 1440 ? 900 : 844 });
    await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    const trigger = page.getByRole("button", { name: /Уведомления/ });
    const visible = await trigger.isVisible();
    console.log(`notification ${width}px: triggerVisible=${visible}`);
    expect.soft(visible, `notification trigger @${width}px`).toBe(true);
    if (!visible) continue;
    await trigger.click();
    const panel = page.getByRole("region", { name: "Уведомления" });
    await expect(panel.getByText(item.subject)).toBeVisible();
    const rect = await panel.boundingBox();
    expect(rect).not.toBeNull();
    const scrollWidth = await page.evaluate(() => document.documentElement.scrollWidth);
    console.log(`notification ${width}px: panel=${JSON.stringify(rect)} scrollWidth=${scrollWidth}`);
    expect(rect!.x).toBeGreaterThanOrEqual(0);
    expect(rect!.x + rect!.width).toBeLessThanOrEqual(width + 1);
    expect(scrollWidth).toBeLessThanOrEqual(width + 1);
    await page.keyboard.press("Escape");
    await expect(panel).toHaveCount(0);
    await expect(trigger).toBeFocused();
  }
  if (!(await page.getByRole("button", { name: /Уведомления/ }).isVisible())) return;
  failNext = true;
  const failed = page.waitForResponse((response) => response.url().endsWith("/notifications") && response.status() === 503);
  await page.goto("/legal/privacy");
  await failed;
  const trigger = page.getByRole("button", { name: /Уведомления/ });
  const panel = page.getByRole("region", { name: "Уведомления" });
  await trigger.click();
  await expect(panel.getByRole("alert")).toHaveText("Не удалось загрузить уведомления.");
  await panel.getByRole("button", { name: "Попробовать ещё раз" }).click();
  await expect(panel.getByText(item.subject)).toBeVisible();
  await expect(trigger).toBeFocused();
});
