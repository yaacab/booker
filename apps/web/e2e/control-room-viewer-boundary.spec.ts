import { expect, test } from "@playwright/test";
import { API_BASE, injectSession, postJson, register } from "./helpers";

test("real Control Room gives owners edit access, viewers read access, and denies a foreign event", async ({ browser, request, baseURL }, info) => {
  test.setTimeout(90_000);
  expect(process.env.BOOKER_RUNTIME_ENV).toBe("test");
  expect(new URL(API_BASE).hostname).toBe("127.0.0.1");
  expect(process.env.BOOKER_DATABASE_URL?.startsWith("sqlite:////tmp/")).toBe(true);

  const suffix = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
  const eventTitle = `Синтетическое событие ${suffix}`;
  const owner = await register(request, `cr-owner-${suffix}@booker.test`, "Владелец события");
  const ownerOrg = await postJson<{ id: string }>(request, "/orgs", owner.token, {
    name: "Синтетическая команда события", kind: "customer",
  });
  const event = await postJson<{ id: string; title: string }>(request, "/events", owner.token, {
    organization_id: ownerOrg.id,
    title: eventTitle,
    city: "Москва",
    event_date: new Date(Date.now() + 30 * 86_400_000).toISOString(),
    guest_count: 40,
    budget_rub: 123_000,
    requirements: [{ category_code: "dj", qty: 1 }],
  }, ownerOrg.id);

  const viewer = await register(request, `cr-viewer-${suffix}@booker.test`, "Наблюдатель события");
  await postJson(request, `/orgs/${ownerOrg.id}/members`, owner.token, {
    user_id: viewer.user_id, role: "viewer",
  }, ownerOrg.id);

  const foreignOwner = await register(request, `cr-foreign-${suffix}@booker.test`, "Другой владелец");
  const foreignOrg = await postJson<{ id: string }>(request, "/orgs", foreignOwner.token, {
    name: "Другая синтетическая команда", kind: "customer",
  });
  const foreignEventTitle = `Чужое событие ${suffix}`;
  const foreignEvent = await postJson<{ id: string }>(request, "/events", foreignOwner.token, {
    organization_id: foreignOrg.id,
    title: foreignEventTitle,
    event_date: new Date(Date.now() + 31 * 86_400_000).toISOString(),
  }, foreignOrg.id);

  for (const width of [320, 390, 1440]) {
    const context = await browser.newContext({
      baseURL,
      viewport: { width, height: width < 500 ? 844 : 900 },
      reducedMotion: "reduce",
      serviceWorkers: "block",
      proxy: { server: "http://127.0.0.1:9", bypass: "127.0.0.1" },
    });
    let unexpectedWrites = 0;
    try {
      await context.route(url => url.protocol === "http:" || url.protocol === "https:", async route => {
        const url = new URL(route.request().url());
        if (url.origin === new URL(baseURL!).origin) return route.continue();
        if (url.origin !== new URL(API_BASE).origin) return route.abort();
        if (url.pathname === "/analytics/events" && route.request().method() === "POST") {
          return route.fulfill({ status: 204, headers: { "access-control-allow-origin": new URL(baseURL!).origin } });
        }
        if (!["GET", "OPTIONS"].includes(route.request().method())) {
          unexpectedWrites += 1;
          return route.abort();
        }
        return route.continue();
      });

      const page = await context.newPage();
      const facts = page.getByRole("region", { name: "Параметры события" });
      await injectSession(page, owner.token, ownerOrg.id);
      await page.goto(`/events/${event.id}`);
      await expect(page.getByRole("heading", { name: eventTitle })).toBeVisible();
      await expect(page.getByRole("button", { name: "Редактировать состав" })).toBeVisible();
      await expect(facts).toContainText("до 123 000 ₽");
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
      await page.screenshot({ path: info.outputPath(`${width}-owner.png`), fullPage: true });

      await injectSession(page, viewer.token, ownerOrg.id);
      await page.goto(`/events/${event.id}`);
      await expect(page.getByRole("heading", { name: eventTitle })).toBeVisible();
      await expect(facts).toContainText("до 123 000 ₽");
      await expect(page.getByRole("button", { name: "Редактировать состав" })).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Добавить роли" })).toHaveCount(0);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
      await page.screenshot({ path: info.outputPath(`${width}-viewer.png`), fullPage: true });

      await page.goto(`/events/${foreignEvent.id}`);
      await expect(page.locator("main p[role=alert]")).toHaveText("Нет доступа к организации");
      await expect(page.getByRole("link", { name: "Вернуться в кабинет" })).toBeVisible();
      await expect(page.getByRole("heading", { name: foreignEventTitle })).toHaveCount(0);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
      await page.screenshot({ path: info.outputPath(`${width}-foreign-denied.png`), fullPage: true });
    } finally {
      await context.close();
    }
    expect(unexpectedWrites, `Unexpected browser mutation at ${width}px`).toBe(0);
  }
});
