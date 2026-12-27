import { expect, test, type Page } from "@playwright/test";
import { API_BASE } from "./helpers";

const dateA = "2027-02-12";
const dateB = "2027-03-08";
const ids = ["demo-1", "demo-2", "demo-3", "demo-4"];
const baseFields = ["name", "city", "category", "verified", "capacity", "honorarium_hint"];
const query = (type = "artist", date?: string) => `/compare?${new URLSearchParams({ type, ids: ids.join(","), ...(date ? { date } : {}) })}`;

async function fixture(page: Page, baseURL: string, type = "artist") {
  let mode: "ok" | "503" | "legacy" | "mismatch" = "ok";
  let delayA = false;
  let released!: () => void;
  const gate = new Promise<void>(resolve => { released = resolve; });
  const observed: { ids: string | null; type: string | null; date: string | null }[] = [];
  let writes = 0;
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.route(url => url.protocol === "http:" || url.protocol === "https:", async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin === new URL(baseURL).origin) return route.continue();
    if (url.origin !== new URL(API_BASE).origin) return route.abort();
    const headers = { "access-control-allow-origin": "*", "access-control-allow-headers": "content-type,authorization,x-booker-org", "access-control-allow-methods": "GET,OPTIONS" };
    if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers });
    if (request.method() !== "GET") { writes++; return route.abort(); }
    const reply = (json: unknown, status = 200) => route.fulfill({ status, headers, json });
    if (url.pathname === "/compare") {
      const date = url.searchParams.get("date");
      observed.push({ ids: url.searchParams.get("ids"), type: url.searchParams.get("target_type"), date });
      const currentMode = mode;
      if (date === dateA && delayA) await gate;
      if (currentMode === "503") return reply({ detail: "Синтетический временный сбой" }, 503);
      const includeDate = date && currentMode !== "legacy";
      const columns = ids.map((id, index) => ({
        id, name: `Демо ${index + 1}`, city: "Москва", category: type === "venue" ? "venue" : "dj", verified: true,
        capacity: 90 + index * 10, honorarium_hint: "от 25 000 ₽",
        ...(includeDate ? { availability_on_date: (date === dateA ? index === 0 : index === 1) ? "published_open" : "unknown" } : {}),
      }));
      try {
        return await reply({
          fields: baseFields, detail_fields: includeDate ? ["availability_on_date"] : [],
          columns, ...(includeDate ? { availability_date: currentMode === "mismatch" ? dateA : date } : {}),
          note: "Предварительные условия.",
        });
      } catch { return; }
    }
    if (ids.some(id => url.pathname === `/${type}s/${id}`)) return reply({ media_url: null });
    return reply({ items: [], venues: [] });
  });
  return { observed, getWrites: () => writes, setMode: (v: typeof mode) => { mode = v; }, delay: () => { delayA = true; }, release: () => { delayA = false; released(); } };
}

const dateName = "Дата события (МСК)";
const rowName = "Доступность на дату";
const published = "Есть опубликованное окно";
const unknown = "Нет подтверждённых данных";
const unsupported = "Не удалось подтвердить доступность на выбранную дату";

function dateRow(page: Page) { return page.getByRole("row").filter({ has: page.getByRole("rowheader", { name: rowName }) }); }

test("explicit compare date URL selection, stale read cancellation, retry, back/forward, clear and legacy response", async ({ page, baseURL }, info) => {
  const f = await fixture(page, baseURL!);
  await page.goto(query());
  await expect(page.getByRole("table")).toBeVisible();
  const input = page.getByLabel(dateName);
  const apply = page.getByRole("button", { name: "Проверить дату" });
  const clear = page.getByRole("button", { name: "Сбросить дату" });
  await expect(input).toHaveValue("");
  await expect(dateRow(page)).toHaveCount(0);
  expect(f.observed.at(-1)).toEqual({ ids: ids.join(","), type: "artist", date: null });

  f.delay();
  await input.fill(dateA);
  await apply.click();
  await expect(page).toHaveURL(url => url.searchParams.get("date") === dateA && url.searchParams.get("ids") === ids.join(","));
  await expect.poll(() => f.observed.at(-1)?.date).toBe(dateA);
  await expect(dateRow(page)).toHaveCount(0);
  await input.fill(dateB);
  await expect(page.getByText("Выбранная дата сравнения: 12.02.2027 (МСК).")).toBeVisible();
  await apply.click();
  await expect(page).toHaveURL(url => url.searchParams.get("date") === dateB);
  await expect(dateRow(page).getByRole("cell")).toHaveText([unknown, published, unknown, unknown]);
  await expect(page.getByText("Выбранная дата сравнения: 08.03.2027 (МСК).")).toBeVisible();
  f.release();
  await expect(dateRow(page).getByRole("cell")).toHaveText([unknown, published, unknown, unknown]);

  f.setMode("503");
  await page.reload();
  await expect(page.getByRole("button", { name: "Повторить загрузку сравнения" })).toBeVisible();
  await expect(input).toHaveValue(dateB);
  f.setMode("ok");
  await page.getByRole("button", { name: "Повторить загрузку сравнения" }).click();
  await expect(dateRow(page).getByRole("cell")).toHaveText([unknown, published, unknown, unknown]);
  expect(f.observed.at(-1)).toEqual({ ids: ids.join(","), type: "artist", date: dateB });

  await page.goBack();
  await expect(input).toHaveValue(dateA);
  await expect(dateRow(page).getByRole("cell")).toHaveText([published, unknown, unknown, unknown]);
  await page.goForward();
  await expect(input).toHaveValue(dateB);
  await expect(dateRow(page).getByRole("cell")).toHaveText([unknown, published, unknown, unknown]);

  for (const mode of ["legacy", "mismatch"] as const) {
    f.setMode(mode);
    await page.reload();
    await expect(page.getByRole("table")).toBeVisible();
    await expect(page.getByText(unsupported, { exact: false })).toBeVisible();
    await expect(dateRow(page)).toHaveCount(0);
    await expect(input).toHaveValue(dateB);
  }
  f.setMode("ok");
  await clear.click();
  await expect(page).toHaveURL(url => !url.searchParams.has("date") && url.searchParams.get("ids") === ids.join(","));
  await expect(page.getByRole("table")).toBeVisible();
  await expect(input).toHaveValue("");
  await expect(dateRow(page)).toHaveCount(0);
  expect(f.observed.at(-1)).toEqual({ ids: ids.join(","), type: "artist", date: null });
  expect(f.getWrites()).toBe(0);
  await page.screenshot({ path: info.outputPath("date-cleared.jpg"), type: "jpeg", quality: 90 });
});

test("malformed date stays in URL and is rejected locally until corrected or cleared", async ({ page, baseURL }) => {
  const f = await fixture(page, baseURL!);
  for (const path of [query("artist", "2027-02-30"), query("artist", dateA) + "&date=" + dateB]) {
    const before = f.observed.length;
    await page.goto(path);
    await expect(page.getByRole("alert").filter({ hasText: "Некорректная дата" })).toBeVisible();
    expect(f.observed.length).toBe(before);
    expect(new URL(page.url()).searchParams.getAll("date")).toEqual(new URL(path, baseURL).searchParams.getAll("date"));
    await expect(dateRow(page)).toHaveCount(0);
  }
  await page.getByRole("button", { name: "Сбросить дату" }).click();
  await expect(page).toHaveURL(url => !url.searchParams.has("date") && url.searchParams.get("ids") === ids.join(","));
  await expect(page.getByRole("table")).toBeVisible();
  expect(f.observed.at(-1)?.date).toBeNull();
  const beforeInvalid = f.observed.length;
  await page.goto("/compare?type=artist&ids=demo-1&date=2027-02-30");
  await expect(page.getByRole("heading", { name: "Кого сравним?" })).toBeVisible();
  expect(f.observed.length).toBe(beforeInvalid);
  expect(f.getWrites()).toBe(0);
});

for (const [width, height] of [[320, 720], [390, 844], [430, 932], [1440, 900]]) {
  test(`venue date and existing comparison table geometry at ${width}px`, async ({ page, baseURL }, info) => {
    const f = await fixture(page, baseURL!, "venue");
    await page.setViewportSize({ width, height });
    await page.goto(query("venue", dateB));
    await expect(dateRow(page).getByRole("cell")).toHaveText([unknown, published, unknown, unknown]);
    await expect(page.getByLabel(dateName)).toHaveValue(dateB);
    await expect(page.getByText(/не означает занятость/)).toBeVisible();
    await expect(page.getByRole("link", { name: "Открыть профиль", exact: false }).first()).toBeVisible();
    const doc = await page.evaluate(() => document.documentElement.scrollWidth);
    expect(doc).toBe(width);
    await page.screenshot({ path: info.outputPath(`compare-date-${width}.jpg`), type: "jpeg", quality: 90 });
    const region = page.getByRole("region", { name: "Таблица сравнения кандидатов" });
    if (width < 768) {
      const before = await dateRow(page).getByRole("rowheader").evaluate(el => el.getBoundingClientRect().left);
      await region.evaluate(el => { el.scrollLeft = el.scrollWidth; });
      const after = await dateRow(page).getByRole("rowheader").evaluate(el => el.getBoundingClientRect().left);
      expect(Math.abs(before - after)).toBeLessThanOrEqual(1);
    }
    await dateRow(page).evaluate(el => el.scrollIntoView({ block: "center", behavior: "instant" }));
    await page.screenshot({ path: info.outputPath(`compare-date-row-${width}.jpg`), type: "jpeg", quality: 90 });
    const last = page.locator(".compare-table tfoot a").last();
    await expect(last).toHaveAttribute("href", "/venues/demo-4");
    await last.click({ trial: true });
    expect(f.getWrites()).toBe(0);
  });
}
