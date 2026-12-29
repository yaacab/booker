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

test("incomplete team reads never masquerade as empty editable composition", async ({ browser, request, baseURL }, info) => {
  test.setTimeout(120_000);
  expect(process.env.BOOKER_RUNTIME_ENV).toBe("test");
  expect(process.env.BOOKER_DATABASE_URL).toMatch(/^sqlite:\/\/\/\/tmp\//);
  expect(new URL(API_BASE).hostname).toBe("127.0.0.1");
  expect(new URL(baseURL!).hostname).toBe("127.0.0.1");
  const customer = await register(request, `e2e-event-partial-${Date.now()}@booker.test`, "E2E Заказчик");
  const org = await postJson<{ id: string }>(request, "/orgs", customer.token, { name: "E2E Событие", kind: "customer" });
  const catalog = await getJson<{ items: { id: string; name: string }[] }>(request, "/catalog/search?city=Москва&category=dj", customer.token, org.id);
  const artist = catalog.items.find(item => item.name === "DJ Nova")!;
  expect(artist).toBeTruthy();
  const title = "E2E Событие · неполное чтение";
  const event = await postJson<{ id: string; requirements: { id: string; category_code: string }[] }>(request, "/events", customer.token, {
    organization_id: org.id, title, city: "Москва", event_date: new Date(Date.now() + 35 * 86400_000).toISOString(),
    guest_count: 80, budget_rub: 200000, requirements: [{ category_code: "dj", qty: 1 }, { category_code: "host", qty: 1 }],
  }, org.id);
  const dj = event.requirements.find(r => r.category_code === "dj")!;
  const host = event.requirements.find(r => r.category_code === "host")!;
  const existing = await postJson<{ id: string }>(request, `/events/${event.id}/requests`, customer.token, { resource_type: "artist", resource_id: artist.id, requirement_id: dj.id }, org.id);
  const empty = await postJson<{ id: string }>(request, "/events", customer.token, { organization_id: org.id, title: "E2E Событие без состава", event_date: new Date(Date.now() + 35 * 86400_000).toISOString() }, org.id);
  const path = `/events/${event.id}`;
  const read = () => getJson<{ requirements: { id: string }[]; requests: { id: string; requirement_id: string }[] }>(request, path, customer.token, org.id);
  for (const viewport of [{ width: 390, height: 844 }, { width: 1440, height: 900 }]) {
    const context = await browser.newContext({ baseURL, viewport, reducedMotion: "reduce", serviceWorkers: "block", proxy: { server: "http://127.0.0.1:9", bypass: "127.0.0.1" } });
    let writes = 0;
    let missing: ("requirements" | "requests")[] = [];
    let malformed: { field: "requirements" | "requests"; value: unknown; label: string } | null = null;
    let failRead = false;
    try {
      await context.route(url => url.protocol === "http:" || url.protocol === "https:", async route => {
        const u = new URL(route.request().url());
        if (u.origin === new URL(baseURL!).origin) return route.continue();
        if (u.origin !== new URL(API_BASE).origin) return route.abort();
        const method = route.request().method();
        if (u.pathname === "/analytics/events" && method === "POST") return route.fulfill({ status: 204, headers: { "access-control-allow-origin": new URL(baseURL!).origin } });
        if (!["GET", "OPTIONS"].includes(method)) { writes++; return route.abort(); }
        if (u.pathname === path && method === "GET" && failRead) {
          return route.fulfill({ status: 503, json: { detail: "Synthetic read failure" } });
        }
        if (u.pathname === path && method === "GET" && (missing.length || malformed)) {
          const response = await route.fetch();
          const data = await response.json();
          for (const field of missing) delete data[field];
          if (malformed) data[malformed.field] = malformed.value;
          return route.fulfill({ response, json: data });
        }
        return route.continue();
      });
      const page = await context.newPage();
      await injectSession(page, customer.token, org.id);
      const readiness = page.locator(".event-readiness");
      const team = page.locator(".event-team-section");
      const action = page.getByRole("region", { name: "Ближайшее действие" });
      const retry = page.getByRole("button", { name: "Повторить загрузку события" });
      // Retry is the sole primary recovery action; secondary navigation stays readable.
      failRead = true;
      await page.goto(path);
      const failure = page.getByRole("alert").filter({ hasText: "Сервис временно недоступен" });
      await expect(failure).toBeVisible();
      await expect(retry).toBeVisible();
      await page.screenshot({ path: info.outputPath(`${viewport.width}-error.png`), fullPage: true });
      expect.soft(await retry.evaluate(el => el.classList.contains("secondary")), "primary recovery action").toBe(false);
      expect.soft(await retry.evaluate(el => el.getBoundingClientRect().height)).toBeGreaterThanOrEqual(44);
      expect.soft(await failure.evaluate(el => parseFloat(getComputedStyle(el).fontSize))).toBeGreaterThanOrEqual(16);
      failRead = false;
      await retry.click();
      await expect(page.getByRole("heading", { name: title })).toBeVisible();
      for (const fields of [["requirements"], ["requests"], ["requirements", "requests"]] as const) {
        missing = [...fields];
        await page.goto(path);
        await expect(page.getByRole("heading", { name: title })).toBeVisible();
        await expect(page.getByRole("region", { name: "Параметры события" }).getByText("до 200 000 ₽", { exact: true })).toBeVisible();
        await expect.soft(readiness, fields.join(",")).toContainText("Данные состава не загружены", { timeout: 1000 });
        await expect.soft(readiness.locator("strong")).toHaveCount(0, { timeout: 1000 });
        await expect.soft(team).toContainText("Данные состава не загружены", { timeout: 1000 });
        await expect.soft(team).not.toContainText("Состав пока не указан", { timeout: 1000 });
        await expect.soft(team.getByText(/\d+ ролей/)).toHaveCount(0, { timeout: 1000 });
        await expect.soft(page.getByRole("button", { name: "Редактировать состав" })).toHaveCount(0, { timeout: 1000 });
        await expect.soft(page.locator("#event-role-editor")).toHaveCount(0, { timeout: 1000 });
        await expect.soft(team.getByRole("link", { name: "Найти на эту дату" })).toHaveCount(0, { timeout: 1000 });
        await expect.soft(page.locator(".event-next-steps")).toHaveCount(0, { timeout: 1000 });
        await expect.soft(action).toContainText("Данные состава не загружены", { timeout: 1000 });
        await expect.soft(retry).toBeVisible({ timeout: 1000 });
        await page.screenshot({ path: info.outputPath(`${viewport.width}-partial-${fields.join("-")}.png`), fullPage: true });
        await expect(retry).toBeVisible();
        expect.soft(await retry.evaluate(el => el.classList.contains("secondary")), "primary partial recovery action").toBe(false);
        expect.soft(await retry.evaluate(el => el.getBoundingClientRect().height)).toBeGreaterThanOrEqual(44);
        const partial = team.getByText("Данные состава не загружены.", { exact: true });
        expect.soft(await partial.evaluate(el => parseFloat(getComputedStyle(el).fontSize))).toBeGreaterThanOrEqual(14);
        {

          missing = [];
          const loaded = page.waitForResponse(r => r.request().method() === "GET" && new URL(r.url()).pathname === path && r.status() === 200);
          await retry.click(); await loaded;
          await expect(readiness.getByText("0 / 2", { exact: true })).toBeVisible();
          await expect(team.getByText("Заявка отправлена", { exact: true })).toBeVisible();
          const link = team.locator(".event-role-card").filter({ hasText: "Ведущий" }).getByRole("link", { name: "Найти на эту дату" });
          expect(new URL((await link.getAttribute("href"))!, "http://127.0.0.1").searchParams.get("requirement")).toBe(host.id);
          await expect(page.getByRole("button", { name: "Редактировать состав" })).toBeVisible();
          await expect(retry).toBeHidden();
        }
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(viewport.width);
      }
      missing = [];
      for (const bad of [
        {field:"requirements",value:{id:dj.id},label:"requirements-object"},
        {field:"requirements",value:[null],label:"requirements-null-row"},
        {field:"requests",value:{id:existing.id},label:"requests-object"},
        {field:"requests",value:[null],label:"requests-null-row"},
      ] as const) {
        malformed = bad;
        await page.goto(path);
        await expect(page.getByRole("heading", { name: title })).toBeVisible({timeout:3000});
        await expect(readiness).toContainText("Данные состава повреждены");
        await expect(team).toContainText("Данные состава повреждены");
        await expect(team).not.toContainText("Состав пока не указан");
        await expect(readiness.locator("strong")).toHaveCount(0);
        await expect(page.getByRole("button", {name:"Редактировать состав"})).toHaveCount(0);
        await expect(page.locator("#event-role-editor")).toHaveCount(0);
        await expect(retry).toBeVisible();
        await page.screenshot({path:info.outputPath(`${viewport.width}-malformed-${bad.label}.png`),fullPage:true});
        malformed = null;
        await retry.click();
        await expect(readiness.getByText("0 / 2", {exact:true})).toBeVisible();
        await expect(team.getByText("Заявка отправлена", {exact:true})).toBeVisible();
        await expect(page.getByRole("button", {name:"Редактировать состав"})).toBeVisible();
      }
      await page.goto(`/events/${empty.id}`);
      await expect(page.getByRole("heading", { name: "E2E Событие без состава" })).toBeVisible();
      await expect(readiness.getByText("0 / 0", { exact: true })).toBeVisible();
      await expect(team).toContainText("Состав пока не указан");
      await expect(page.getByRole("button", { name: "Добавить роли" })).toBeVisible();
      await expect(page.getByRole("button", { name: "Редактировать состав" })).toBeVisible();
      const emptyMessage = team.getByText("Состав пока не указан. Добавьте роли в заявке — цена на этом экране не считается.", { exact: true });
      expect.soft(await emptyMessage.evaluate(el => parseFloat(getComputedStyle(el).fontSize))).toBeGreaterThanOrEqual(14);
      const emptyAction = page.getByRole("button", { name: "Добавить роли" });
      expect.soft(await emptyAction.evaluate(el => el.getBoundingClientRect().height)).toBeGreaterThanOrEqual(44);
      await page.screenshot({ path: info.outputPath(`${viewport.width}-empty.png`), fullPage: true });
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(viewport.width);
      expect(writes).toBe(0);
      expect((await read()).requests).toMatchObject([{ id: existing.id, requirement_id: dj.id }]);
      expect((await read()).requirements.map(r => r.id).sort()).toEqual([dj.id, host.id].sort());
    } finally { await context.close(); }
  }
});
