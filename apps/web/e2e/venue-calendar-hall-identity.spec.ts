import { expect, test } from "@playwright/test";
import { API_BASE, apiHealth, getJson, injectSession, postJson, register } from "./helpers";
import { moscowDay } from "../lib/calendarMonth";

type VenueDetail = {
  halls: { id: string; name: string }[];
  slots: { id: string; hall: string; status: string }[];
};

test("venue calendar uses real hall names and explicitly groups same-name halls", async ({ page, request }) => {
  test.setTimeout(60_000);
  test.skip(!(await apiHealth(request)), "API недоступен");
  const owner = await register(request, `e2e-hall-identity-${Date.now()}@booker.test`, "E2E Владелец календаря");
  const org = await postJson<{ id: string }>(request, "/orgs", owner.token, {
    name: "E2E Площадка календаря", kind: "venue", city: "Москва",
  });
  const title = "E2E Проверка залов";
  const venue = await postJson<{ id: string; hall_id: string }>(request, "/venues", owner.token, {
    organization_id: org.id, name: title, city: "Москва", capacity: 100,
  }, org.id);
  const primaryName = "Основной зал";
  const emptyName = "Малый зал без слотов";
  const path = `/venues/${venue.id}`;
  const empty = await postJson<{ id: string }>(request, `${path}/halls`, owner.token, {
    name: emptyName, capacity: 40,
  }, org.id);
  const day = moscowDay(new Date(Date.now() + 2 * 86400_000).toISOString());
  await postJson(request, "/slots", owner.token, {
    resource_type: "hall", resource_id: venue.hall_id,
    starts_at: `${day}T12:00:00+03:00`, ends_at: `${day}T14:00:00+03:00`,
  }, org.id);
  const detail = await getJson<VenueDetail>(request, path, owner.token, org.id);
  expect(detail.halls).toEqual(expect.arrayContaining([
    expect.objectContaining({ id: venue.hall_id, name: primaryName }),
    expect.objectContaining({ id: empty.id, name: emptyName }),
  ]));
  expect(detail.slots).toHaveLength(1);
  expect(detail.slots[0]).toMatchObject({ hall: primaryName, status: "open" });
  const targets = await getJson<{ items: { label: string }[] }>(request,
    `/organizations/${org.id}/calendar-targets`, owner.token, org.id);
  expect(targets.items.map((row) => row.label)).toEqual(expect.arrayContaining([
    `${title} · ${primaryName}`, `${title} · ${emptyName}`,
  ]));

  let mutations = 0;
  page.on("request", (req) => {
    const url = new URL(req.url());
    if (url.origin === API_BASE && (url.pathname.startsWith(path) || url.pathname === "/slots") &&
        !["GET", "OPTIONS"].includes(req.method())) mutations++;
  });
  // Explicitly emulate an older server for the legacy aggregate compatibility regression.
  await page.route(`${API_BASE}${path}`, async route => {
    const response = await route.fetch();
    const body = await response.json();
    await route.fulfill({ response, json: {
      ...body,
      slots: body.slots.map(({ hall_id: _legacyHallId, ...slot }: { hall_id?: string; [key: string]: unknown }) => slot),
    } });
  });
  await injectSession(page, owner.token, org.id);
  await page.goto("/cabinet/venue/calendar");
  const panel = page.getByRole("region", { name: "Календарь залов", exact: true });
  const rows = panel.getByRole("rowheader");
  const filter = panel.getByLabel("Фильтр по залам");
  const view = panel.getByRole("group", { name: "Вид календаря залов" });
  await expect(rows).toHaveCount(2, { timeout: 15_000 });
  await expect(rows.filter({ hasText: new RegExp(`^${primaryName}$`) })).toHaveCount(1);
  await expect(rows.filter({ hasText: new RegExp(`^${emptyName}$`) })).toHaveCount(1);
  await expect(filter.locator("option")).toHaveCount(3);
  await filter.selectOption(emptyName);
  await expect(rows).toHaveText([emptyName]);
  await expect(panel.locator(".venue-week-slot")).toHaveCount(0);
  await filter.selectOption(primaryName);
  if (!(await panel.locator(".venue-week-slot").count())) {
    await panel.getByRole("button", { name: "Следующая неделя" }).click();
  }
  await expect(panel.locator(".venue-week-slot.status-open")).toHaveCount(1);

  await view.getByRole("button", { name: "Месяц" }).click();
  const month = panel.getByRole("region", { name: "Календарь залов по месяцам" });
  const openDay = month.getByRole("button", { name: new RegExp(`^${day}: Свободен`) });
  if (!(await openDay.count())) await month.getByRole("button", { name: "Следующий месяц" }).click();
  await openDay.click();

  // A real duplicate hall name is permitted by the API; the browser route simulates the legacy name-only payload.
  const duplicate = await postJson<{ id: string }>(request, `${path}/halls`, owner.token, {
    name: primaryName, capacity: 60,
  }, org.id);
  await postJson(request, "/slots", owner.token, {
    resource_type: "hall", resource_id: duplicate.id,
    starts_at: `${day}T16:00:00+03:00`, ends_at: `${day}T18:00:00+03:00`,
  }, org.id);
  const duplicated = await getJson<VenueDetail>(request, path, owner.token, org.id);
  expect(duplicated.halls.filter((hall) => hall.name === primaryName).map((hall) => hall.id))
    .toEqual(expect.arrayContaining([venue.hall_id, duplicate.id]));
  expect(duplicated.slots).toHaveLength(2);
  expect(duplicated.slots.every((slot) => slot.hall === primaryName)).toBeTruthy();

  await panel.getByRole("button", { name: "Обновить календарь" }).click();
  await expect(panel.getByText("Доступность конкретного зала неизвестна.", { exact: false })).toBeVisible();
  await expect(filter).toHaveValue(primaryName);
  await expect(filter.locator("option:checked")).toHaveText(`${primaryName} (сводка, залов: 2)`);
  await expect(openDay).toHaveAttribute("aria-label", `${day}: Свободен, интервалов: 2`);
  await expect(openDay).toHaveAttribute("aria-pressed", "true");
  await view.getByRole("button", { name: "Неделя" }).click();
  await expect(rows).toHaveText([`${primaryName} (сводка, залов: 2)`]);
  await expect(panel.locator(".venue-week-slot.status-open")).toHaveCount(2);
  expect(mutations).toBe(0);
});
