import { expect, test } from "@playwright/test";
import { API_BASE, DEMO_ACCOUNTS, apiHealth, fetchMe, getJson, injectSession, login } from "./helpers";
import { moscowDay } from "../lib/calendarMonth";

test("calendar distinguishes same-name halls by explicit IDs and falls back to aggregate for incomplete IDs", async ({ page, request }) => {
  test.setTimeout(60_000);
  test.skip(!(await apiHealth(request)), "API недоступен");
  const session = await login(request, DEMO_ACCOUNTS.venue);
  const me = await fetchMe(request, session.token);
  const org = me.organizations.find(o => o.kind === "venue")!;
  const targets = await getJson<{ items: { venue_id?: string }[] }>(request,
    `/organizations/${org.id}/calendar-targets`, session.token, org.id);
  const venueId = targets.items.find(row => row.venue_id)!.venue_id!;
  const day = moscowDay(new Date(Date.now() + 2 * 86400_000).toISOString());
  const halls = [{ id: "hall-a", name: "Основной зал" }, { id: "hall-b", name: "Основной зал" }, { id: "hall-c", name: "Пустой зал" }];
  const slots = [
    { id: "slot-a", hall: "Основной зал", hall_id: "hall-a", starts_at: `${day}T12:00:00+03:00`, ends_at: `${day}T14:00:00+03:00`, status: "open" },
    { id: "slot-b", hall: "Основной зал", hall_id: "hall-b", starts_at: `${day}T16:00:00+03:00`, ends_at: `${day}T18:00:00+03:00`, status: "held" },
  ];
  let incomplete = false;
  let mutations = 0;
  await page.route(`${API_BASE}/venues/${venueId}`, async route => {
    if (route.request().method() !== "GET") { mutations++; await route.abort(); return; }
    await route.fulfill({ json: { halls, slots: incomplete ? [slots[0], { ...slots[1], hall_id: "unknown" }] : slots } });
  });
  await injectSession(page, session.token, org.id);
  await page.goto("/cabinet/venue/calendar");
  const panel = page.getByRole("region", { name: "Календарь залов", exact: true });
  const rows = panel.getByRole("rowheader");
  const filter = panel.getByLabel("Фильтр по залам");
  const view = panel.getByRole("group", { name: "Вид календаря залов" });
  const warning = panel.getByText("Доступность конкретного зала неизвестна.", { exact: false });
  await expect(rows).toHaveCount(3, { timeout: 15000 });
  await expect(filter.locator("option")).toHaveCount(4);
  await expect(warning).toBeHidden();
  await filter.selectOption("hall-c");
  await expect(rows).toHaveText(["Пустой зал"]);
  await expect(panel.locator(".venue-week-slot")).toHaveCount(0);
  await filter.selectOption("hall-b");
  if (!(await panel.locator(".venue-week-slot").count())) await panel.getByRole("button", { name: "Следующая неделя" }).click();
  await expect(panel.locator(".venue-week-slot.status-held")).toHaveCount(1);
  await expect(panel.locator(".venue-week-slot.status-open")).toHaveCount(0);
  await filter.selectOption("hall-a");
  await expect(panel.locator(".venue-week-slot.status-open")).toHaveCount(1);
  await expect(panel.locator(".venue-week-slot.status-held")).toHaveCount(0);
  await view.getByRole("button", { name: "Месяц" }).click();
  const month = panel.getByRole("region", { name: "Календарь залов по месяцам" });
  const date = month.getByRole("button", { name: new RegExp(`^${day}:`) });
  if (!(await date.count())) await month.getByRole("button", { name: "Следующий месяц" }).click();
  await date.click();
  incomplete = true;
  await panel.getByRole("button", { name: "Обновить календарь" }).click();
  await expect(warning).toBeVisible();
  await expect(filter).toHaveValue("Основной зал");
  await expect(date).toHaveAttribute("aria-pressed", "true");
  await expect(date).toHaveAttribute("aria-label", `${day}: Удержание, интервалов: 2`);
  incomplete = false;
  await panel.getByRole("button", { name: "Обновить календарь" }).click();
  await expect(warning).toBeHidden();
  await expect(filter).toHaveValue("hall-a");
  await expect(date).toHaveAttribute("aria-pressed", "true");
  await expect(date).toHaveAttribute("aria-label", `${day}: Свободен, интервалов: 1`);
  expect(mutations).toBe(0);
});
