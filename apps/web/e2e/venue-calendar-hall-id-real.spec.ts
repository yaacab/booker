import { expect, test } from "@playwright/test";
import { API_BASE, apiHealth, getJson, injectSession, postJson, register } from "./helpers";
import { moscowDay } from "../lib/calendarMonth";

test("integrated venue detail IDs isolate real same-name hall intervals", async ({ page, request }) => {
  test.setTimeout(60_000);
  test.skip(!(await apiHealth(request)), "API недоступен");
  const owner = await register(request, `e2e-real-hall-id-${Date.now()}@booker.test`, "E2E Владелец");
  const org = await postJson<{ id: string }>(request, "/orgs", owner.token, {
    name: "E2E Залы с ID", kind: "venue", city: "Москва",
  });
  const venue = await postJson<{ id: string; hall_id: string }>(request, "/venues", owner.token, {
    organization_id: org.id, name: "E2E Календарь с ID", city: "Москва", capacity: 100,
  }, org.id);
  const path = `/venues/${venue.id}`;
  const same = await postJson<{ id: string }>(request, `${path}/halls`, owner.token, {
    name: "Основной зал", capacity: 60,
  }, org.id);
  const empty = await postJson<{ id: string }>(request, `${path}/halls`, owner.token, {
    name: "Малый зал", capacity: 40,
  }, org.id);
  const day = moscowDay(new Date(Date.now() + 2 * 86400_000).toISOString());
  for (const [id, hour] of [[venue.hall_id, 12], [same.id, 16]] as const) {
    await postJson(request, "/slots", owner.token, {
      resource_type: "hall", resource_id: id, starts_at: `${day}T${hour}:00:00+03:00`,
      ends_at: `${day}T${hour + 2}:00:00+03:00`,
    }, org.id);
  }
  const detail = await getJson<{ halls: { id: string; name: string }[]; slots: { hall_id: string; hall: string }[] }>(
    request, path, owner.token, org.id,
  );
  expect(detail.halls).toHaveLength(3);
  expect(detail.slots).toHaveLength(2);
  expect(detail.slots).toEqual(expect.arrayContaining([
    expect.objectContaining({ hall_id: venue.hall_id, hall: "Основной зал" }),
    expect.objectContaining({ hall_id: same.id, hall: "Основной зал" }),
  ]));

  let mutations = 0;
  page.on("request", req => {
    const url = new URL(req.url());
    if (url.origin === API_BASE && (url.pathname.startsWith(path) || url.pathname === "/slots") &&
      !["GET", "OPTIONS"].includes(req.method())) mutations++;
  });
  await injectSession(page, owner.token, org.id);
  await page.goto("/cabinet/venue/calendar");
  const panel = page.getByRole("region", { name: "Календарь залов", exact: true });
  await expect(panel.getByRole("rowheader")).toHaveCount(3, { timeout: 15000 });
  await expect(panel.getByText("Доступность конкретного зала неизвестна.", { exact: false })).toBeHidden();
  const filter = panel.getByLabel("Фильтр по залам");
  await filter.selectOption(empty.id);
  await expect(panel.locator(".venue-week-slot")).toHaveCount(0);
  await filter.selectOption(venue.hall_id);
  if (!(await panel.locator(".venue-week-slot").count())) await panel.getByRole("button", { name: "Следующая неделя" }).click();
  await expect(panel.locator(".venue-week-slot")).toHaveCount(1);
  await expect(panel.locator(".venue-week-slot")).toContainText("12:00");
  await filter.selectOption(same.id);
  await expect(panel.locator(".venue-week-slot")).toHaveCount(1);
  await expect(panel.locator(".venue-week-slot")).toContainText("16:00");
  expect(mutations).toBe(0);
});

test("venue review: real roles, truthful empty and slotted halls, read-only recovery", async ({ browser, request, baseURL }, info) => {
  test.setTimeout(120_000);
  expect(process.env.BOOKER_RUNTIME_ENV).toBe("test");
  expect(process.env.BOOKER_DATABASE_URL).toMatch(/^sqlite:\/\/\/\/tmp\//);
  expect(new URL(API_BASE).hostname).toBe("127.0.0.1");
  const suffix = Date.now();
  const owner = await register(request, `venue-review-owner-${suffix}@booker.test`, "Владелец");
  const org = await postJson<{ id: string }>(request, "/orgs", owner.token, { name: "Площадка для проверки", kind: "venue", city: "Москва" });
  const venue = await postJson<{ id: string; hall_id: string }>(request, "/venues", owner.token, {
    organization_id: org.id, name: "Залы для проверки", city: "Москва", capacity: 100,
  }, org.id);
  const path = `/venues/${venue.id}`;
  const empty = await postJson<{ id: string }>(request, `${path}/halls`, owner.token, { name: "Малый зал", capacity: 40 }, org.id);
  const day = moscowDay(new Date(Date.now() + 2 * 86400_000).toISOString());
  await postJson(request, "/slots", owner.token, {
    resource_type: "hall", resource_id: venue.hall_id, starts_at: `${day}T12:00:00+03:00`, ends_at: `${day}T14:00:00+03:00`,
  }, org.id);
  for (const [role, width] of [["owner", 320], ["manager", 390], ["viewer", 1440]] as const) {
    const member = role === "owner" ? owner : await register(request, `venue-review-${role}-${suffix}@booker.test`, role);
    if (role !== "owner") await postJson(request, `/orgs/${org.id}/members`, owner.token, { user_id: member.user_id, role }, org.id);
    const context = await browser.newContext({ baseURL, viewport: { width, height: width === 1440 ? 900 : 844 },
      serviceWorkers: "block", proxy: { server: "http://127.0.0.1:9", bypass: "127.0.0.1" } });
    try {
      const page = await context.newPage();
      await injectSession(page, member.token, org.id);
      let writes = 0;
      page.on("request", req => {
        const url = new URL(req.url());
        if (url.origin === API_BASE && (url.pathname.startsWith(path) || url.pathname === "/slots") && !["GET","OPTIONS"].includes(req.method())) writes++;
      });
      await page.goto("/cabinet/venue/halls");
      const halls = page.getByRole("region", { name: "Залы площадки" });
      await expect(halls.getByText("Малый зал", { exact: true })).toBeVisible({ timeout: 15_000 });
      await expect(halls.getByText("Вместимость: 40 гостей")).toBeVisible();
      const add = halls.getByRole("button", { name: "Добавить зал" });
      const edit = halls.getByRole("button", { name: "Изменить", exact: true });
      if (role === "viewer") {
        await expect(add).toHaveCount(0); await expect(edit).toHaveCount(0);
      } else {
        await expect(add).toBeEnabled(); await expect(edit).toHaveCount(2);
      }
      await page.screenshot({ path: info.outputPath(`${role}-${width}-halls.png`), fullPage: true });
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
      await page.goto("/cabinet/venue/calendar");
      const panel = page.getByRole("region", { name: "Календарь залов", exact: true });
      const filter = panel.getByLabel("Фильтр по залам");
      await expect(panel.getByRole("rowheader")).toHaveCount(2, { timeout: 15_000 });
      const navigation = panel.locator(".month-navigation");
      const targets = await navigation.locator("button").evaluateAll(buttons => buttons.map(button => {
        const rect = button.getBoundingClientRect();
        return { width: rect.width, height: rect.height, left: rect.left, right: rect.right };
      }));
      for (const target of targets) {
        expect(target.width).toBeGreaterThanOrEqual(44);
        expect(target.height).toBeGreaterThanOrEqual(44);
        expect(target.left).toBeGreaterThanOrEqual(0);
        expect(target.right).toBeLessThanOrEqual(width);
      }
      await filter.selectOption(empty.id);
      await expect(panel.locator(".venue-week-slot")).toHaveCount(0);
      await expect(panel.getByText("Пустая ячейка — нет опубликованных слотов. Время по Москве.")).toBeVisible();
      await page.screenshot({ path: info.outputPath(`${role}-${width}-empty-slots.png`), fullPage: true });
      await filter.selectOption(venue.hall_id);
      if (!(await panel.locator(".venue-week-slot").count())) await panel.getByRole("button", {name:"Следующая неделя"}).click();
      await expect(panel.locator(".venue-week-slot")).toHaveCount(1);
      await expect(panel.locator(".venue-week-slot")).toContainText("12:00");
      await panel.locator(".venue-week-slot").scrollIntoViewIfNeeded();
      await page.screenshot({ path: info.outputPath(`${role}-${width}-slot.png`), fullPage: true });
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
      if (role === "owner") {
        await page.route(`${API_BASE}${path}`, r => r.fulfill({ status: 503, json: { detail: "Synthetic read failure" } }));
        await panel.getByRole("button", { name: "Обновить календарь" }).click();
        await expect(panel.getByRole("alert")).toBeVisible();
        await expect(panel.getByRole("table")).toBeHidden();
        await page.screenshot({ path: info.outputPath("owner-320-read-error.png"), fullPage: true });
        await page.unroute(`${API_BASE}${path}`);
        await panel.getByRole("button", { name: "Повторить загрузку" }).click();
        await expect(panel.locator(".venue-week-slot")).toHaveCount(1);
        await page.screenshot({ path: info.outputPath("owner-320-recovered.png"), fullPage: true });

      }
      expect(writes).toBe(0);
    } finally { await context.close(); }
  }
});
