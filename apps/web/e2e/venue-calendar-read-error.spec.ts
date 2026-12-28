import { expect, test } from "@playwright/test";
import { API_BASE, DEMO_ACCOUNTS, apiHealth, fetchMe, getJson, injectSession, login } from "./helpers";
import { moscowDay } from "../lib/calendarMonth";

test("venue calendar retries failed reads without stale availability or losing calendar preferences", async ({ page, request }, info) => {
  test.setTimeout(60_000);
  test.skip(!(await apiHealth(request)), "API недоступен");
  const session = await login(request, DEMO_ACCOUNTS.venue);
  const me = await fetchMe(request, session.token);
  const org = me.organizations.find((o) => o.kind === "venue");
  expect(org?.id).toBeTruthy();
  const targets = await getJson<{ items: { venue_id?: string; resource_type: string; label: string }[] }>(
    request, `/organizations/${org!.id}/calendar-targets`, session.token, org!.id,
  );
  const target = targets.items.find((item) => item.resource_type === "hall" && item.venue_id);
  expect(target?.venue_id).toBeTruthy();
  const path = `/venues/${target!.venue_id}`;
  const realVenue = await getJson<{ slots: { hall: string; starts_at: string; status: string }[] }>(
    request, path, session.token, org!.id,
  );
  const openSlot = realVenue.slots.find((slot) => slot.status === "open");
  expect(openSlot).toBeTruthy();

  let failRead = true;
  let delayFailure = false;
  let started!: () => void;
  let release!: () => void;
  const readStarted = new Promise<void>((resolve) => { started = resolve; });
  const readReleased = new Promise<void>((resolve) => { release = resolve; });
  let mutations = 0;
  await page.route(`${API_BASE}${path}`, async (route) => {
    if (route.request().method() !== "GET") {
      mutations++;
      await route.fulfill({ status: 500, json: { detail: "Unexpected mutation" } });
    } else if (failRead) {
      if (delayFailure) {
        started();
        await readReleased;
      }
      await route.fulfill({ status: 503, json: { detail: "Synthetic calendar read failure" } });
    } else await route.continue();
  });
  await injectSession(page, session.token, org!.id);
  await page.goto("/cabinet/venue/calendar");
  const panel = page.getByRole("region", { name: "Календарь залов", exact: true });
  const week = panel.getByRole("table", { name: "Опубликованные слоты по залам. Время московское." });
  const month = panel.getByRole("region", { name: "Календарь залов по месяцам" });
  const failure = panel.getByRole("alert").filter({ hasText: "Не удалось загрузить календарь залов." });
  const retry = panel.getByRole("button", { name: "Повторить загрузку" });
  await expect(failure).toBeVisible({ timeout: 15_000 });
  await expect(week).toBeHidden();
  await expect(month).toBeHidden();
  await expect(retry).toBeVisible();

  failRead = false;
  await retry.click();
  await expect(week).toBeVisible();
  const filter = panel.getByLabel("Фильтр по залам");
  const holds = panel.getByLabel("Показывать удержания");
  const view = panel.getByRole("group", { name: "Вид календаря залов" });
  await filter.selectOption({ label: openSlot!.hall });
  const selectedHallValue = await filter.inputValue();
  await holds.uncheck();
  await view.getByRole("button", { name: "Месяц" }).click();
  await expect(month).toBeVisible();
  const day = moscowDay(openSlot!.starts_at);
  const openDay = month.getByRole("button", { name: new RegExp(`^${day}: Свободен`) });
  if (!(await openDay.count())) await month.getByRole("button", { name: "Следующий месяц" }).click();
  await expect(openDay).toBeVisible();
  await openDay.click();

  failRead = true;
  delayFailure = true;
  await panel.getByRole("button", { name: "Обновить календарь" }).click();
  await readStarted;
  await expect(panel.getByRole("status")).toContainText("Загружаем календарь");
  await expect(month).toBeHidden();
  await expect(week).toBeHidden();
  release();
  await expect(failure).toBeVisible();
  await expect(month).toBeHidden();
  await expect(week).toBeHidden();

  failRead = false;
  await retry.click();
  await expect(month).toBeVisible();
  await expect(openDay).toHaveAttribute("aria-pressed", "true");
  await expect(filter).toHaveValue(selectedHallValue);
  await expect(holds).not.toBeChecked();
  await expect(view.getByRole("button", { name: "Месяц" })).toHaveAttribute("aria-pressed", "true");
  await expect(failure).toBeHidden();
  // An incomplete successful HTTP response is unknown, not zero slots.
  await page.unroute(`${API_BASE}${path}`);
  for (const [field, malformed] of [["slots", undefined], ["halls", undefined], ["slots", {}], ["halls", null]] as const) {
    await page.route(`${API_BASE}${path}`, async r => {
      const response = await r.fetch();
      const body = await response.json();
      if (malformed === undefined) delete body[field];
      else body[field] = malformed;
      await r.fulfill({ response, json: body });
    });
    await panel.getByRole("button", { name: "Обновить календарь" }).click();
    await expect(failure).toBeVisible();
    await expect(week).toBeHidden();
    await expect(month).toBeHidden();
    if (field === "slots" && malformed === undefined) await page.screenshot({path: info.outputPath("partial-response-error.png"), fullPage:true});
    await page.unroute(`${API_BASE}${path}`);
    await retry.click();
    await expect(openDay).toBeVisible();
    await expect(openDay).toHaveAttribute("aria-pressed", "true");
    await expect(filter).toHaveValue(selectedHallValue);
    await expect(holds).not.toBeChecked();
  }
  await page.screenshot({path: info.outputPath("partial-response-recovered.png"), fullPage:true});
  await page.route(`${API_BASE}${path}`, async r => {
    const response = await r.fetch();
    const body = await response.json();
    await r.fulfill({ response, json: { ...body, slots: [] } });
  });
  await panel.getByRole("button", { name: "Обновить календарь" }).click();
  await expect(month).toBeVisible();
  await expect(failure).toBeHidden();
  await view.getByRole("button", { name: "Неделя" }).click();
  await expect(week).toBeVisible();
  await expect(panel.locator(".venue-week-slot")).toHaveCount(0);
  await expect(panel.getByText("Пустая ячейка — нет опубликованных слотов. Время по Москве.")).toBeVisible();
  await page.unroute(`${API_BASE}${path}`);
  await panel.getByRole("button", { name: "Обновить календарь" }).click();
  await view.getByRole("button", { name: "Месяц" }).click();
  await expect(openDay).toBeVisible();
  expect(mutations).toBe(0);
});
