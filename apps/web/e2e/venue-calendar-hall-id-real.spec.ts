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
