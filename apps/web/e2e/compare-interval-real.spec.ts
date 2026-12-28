import { expect, test, type APIResponse } from "@playwright/test";
import { API_BASE, DEMO_ACCOUNTS, fetchMe, login } from "./helpers";

const dayMs = 86_400_000;
const published = "Есть опубликованное окно";
const unknown = "Нет подтверждённых данных";

function moscowDateIn(days: number): string {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en", {
    timeZone: "Europe/Moscow", year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(new Date()).map(({ type, value }) => [type, value]));
  return new Date(Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day) + days)).toISOString().slice(0, 10);
}

async function successful(response: APIResponse, label: string) {
  expect(response.ok(), `${label}: HTTP ${response.status()}`).toBe(true);
  return response.json();
}

type CompareResponse = {
  availability_date?: string;
  availability_starts_at?: string;
  availability_ends_at?: string;
  detail_fields: string[];
  columns: {
    id: string; honorarium_hint: string;
    availability_on_date?: "published_open" | "unknown";
    availability_on_interval?: "published_open" | "unknown";
  }[];
};

test("real public compare confirms explicitly selected Moscow cross-midnight interval, retries, and clears only time", async ({ page, request, baseURL }, info) => {
  test.setTimeout(90_000);
  const api = new URL(API_BASE);
  const web = new URL(baseURL!);
  const isIsolated = (url: URL, ordinaryPort: string) => url.protocol === "http:" && url.hostname === "127.0.0.1" && !!url.port && url.port !== ordinaryPort;
  if (process.env.BOOKER_RUNTIME_ENV !== "test" || process.env.BOOKER_ALLOW_DEMO_SEED !== "1" ||
      !process.env.BOOKER_DATABASE_URL?.startsWith("sqlite:////tmp/") ||
      !process.env.BOOKER_UPLOAD_DIR?.startsWith("/tmp/") ||
      !process.env.BOOKER_E2E_TOKEN_CACHE?.startsWith("/tmp/") ||
      process.env.BOOKER_PAYMENT_PROVIDER !== "stub" || process.env.BOOKER_EMAIL_PROVIDER !== "disabled" ||
      (process.env.BOOKER_SMS_PROVIDER || "disabled") !== "disabled" || (process.env.BOOKER_PUSH_PROVIDER || "disabled") !== "disabled" ||
      !isIsolated(api,"8000") || !isIsolated(web,"3000") || api.origin === web.origin ||
      process.env.BOOKER_CORS_ORIGINS !== web.origin) {
    throw new Error("Compare interval fixture requires isolated loopback test SQLite, token cache, uploads and disabled delivery");
  }

  // Both published candidates have a real open window on the selected Moscow day.
  // Only the first covers the entire requested 22:00–01:00 interval in one slot.
  const selectedDate = moscowDateIn(40);
  const nextDate = moscowDateIn(41);
  const nearDate = moscowDateIn(14);
  const begins = `${selectedDate}T22:00:00+03:00`;
  const ends = `${nextDate}T01:00:00+03:00`;
  const canonical = (value: string) => new Date(value).toISOString().replace(".000Z", "Z");
  const artist = await login(request, DEMO_ACCOUNTS.artist);
  const admin = await login(request, DEMO_ACCOUNTS.admin);
  const org = (await fetchMe(request, artist.token)).organizations.find(item => item.kind === "artist");
  if (!org) throw new Error("Missing isolated demo artist workspace");
  const headers = { Authorization: `Bearer ${artist.token}`, "X-Booker-Org": org.id };
  const fixtures = [
    { name: "Synthetic Interval Full", amount: 45000, end: ends },
    { name: "Synthetic Interval Partial", amount: 70000, end: `${selectedDate}T23:00:00+03:00` },
  ];
  const candidateIds: string[] = [];
  for (const fixture of fixtures) {
    const profile = await successful(await request.post(`${API_BASE}/artists`, {
      headers, data: { organization_id: org.id, name: fixture.name, category: "dj", city: "Москва" },
    }), "create synthetic artist");
    const id = profile.id as string;
    expect(id).toBeTruthy();
    candidateIds.push(id);
    for (const [start, end] of [
      [`${nearDate}T18:00:00+03:00`, `${nearDate}T20:00:00+03:00`],
      [begins, fixture.end],
    ]) {
      const slot = await successful(await request.post(`${API_BASE}/slots`, { headers, data: {
        resource_type: "artist", resource_id: id, starts_at: canonical(start), ends_at: canonical(end),
      }}), "create synthetic open slot");
      expect(slot.status).toBe("open");
    }
    await successful(await request.post(`${API_BASE}/artists/${id}/tariffs`, {
      headers, data: { title: "Synthetic interval tariff", honorarium_rub: fixture.amount },
    }), "create positive synthetic tariff");
    await successful(await request.post(`${API_BASE}/admin/verifications`, {
      headers: { Authorization: `Bearer ${admin.token}` },
      data: { target_type: "artist", target_id: id, approve: true, notes: "Synthetic interval comparison fixture" },
    }), "approve synthetic profile");
    await successful(await request.put(`${API_BASE}/artists/${id}/publication-evidence`, { headers, data: {
      media_url: "/design/puzzle-dj.png", media_source_url: "/design/puzzle-dj.png", media_rights_status: "owned", rights_attested: true,
      calendar_confirmed_through: new Date(Date.now() + 90 * dayMs).toISOString(),
    }}), "record synthetic publication evidence");
    await successful(await request.put(`${API_BASE}/artists/${id}/publication`, {
      headers, data: { enabled: true, state_version: 0 },
    }), "publish synthetic profile");
  }
  const ids = candidateIds.join(",");
  const compare = (more: Record<string, string>) => `${API_BASE}/compare?${new URLSearchParams({target_type:"artist",ids,...more})}`;
  const dayBaseline = await successful(await request.get(compare({ date: selectedDate })), "real day comparison") as CompareResponse;
  expect(dayBaseline.columns.map(column => column.availability_on_date)).toEqual(["published_open", "published_open"]);
  expect(dayBaseline.availability_starts_at).toBeUndefined();
  expect((await request.get(compare({ date: selectedDate, starts_at: begins }))).status()).toBe(400);
  const intervalBaseline = await successful(await request.get(compare({
    date: selectedDate, starts_at: begins, ends_at: ends,
  })), "real interval comparison") as CompareResponse;
  expect(intervalBaseline.availability_date).toBe(selectedDate);
  expect(intervalBaseline.availability_starts_at).toBe(canonical(begins));
  expect(intervalBaseline.availability_ends_at).toBe(canonical(ends));
  expect(intervalBaseline.detail_fields).toEqual(dayBaseline.detail_fields.map(field => field === "availability_on_date" ? "availability_on_interval" : field));
  expect(intervalBaseline.columns.map(column => column.availability_on_interval)).toEqual(["published_open", "unknown"]);
  expect(intervalBaseline.columns.every(column => column.availability_on_date === undefined)).toBe(true);

  let failIntervalRead = true;
  let browserWrites = 0;
  const observed: { ids: string | null; type: string | null; date: string | null; start: string | null; end: string | null }[] = [];
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.route(url => url.protocol === "http:" || url.protocol === "https:", async route => {
    const req = route.request(); const url = new URL(req.url());
    if (url.origin !== api.origin && url.origin !== web.origin) return route.abort();
    if (!["GET", "OPTIONS"].includes(req.method())) { browserWrites++; return route.abort(); }
    if (url.origin === api.origin && url.pathname === "/compare" && req.method() === "GET") {
      const start = url.searchParams.get("starts_at"), end = url.searchParams.get("ends_at");
      observed.push({ ids: url.searchParams.get("ids"), type: url.searchParams.get("target_type"), date: url.searchParams.get("date"), start, end });
      if (start && end && failIntervalRead) return route.fulfill({
        status: 503, json: { detail: "Synthetic temporary interval read failure" },
        headers: { "Access-Control-Allow-Origin": web.origin },
      });
    }
    return route.continue();
  });
  const isCompare = (response: {url():string;status():number}, interval: boolean, status: number) => {
    const url = new URL(response.url());
    return url.origin === api.origin && url.pathname === "/compare" &&
      url.searchParams.get("date") === selectedDate &&
      url.searchParams.get("starts_at") === (interval ? begins : null) &&
      url.searchParams.get("ends_at") === (interval ? ends : null) &&
      response.status() === status;
  };
  const table = page.getByRole("table");
  const dayRow = table.getByRole("row").filter({has:page.getByRole("rowheader",{name:"Доступность на дату",exact:true})});
  const intervalRow = table.getByRole("row").filter({has:page.getByRole("rowheader",{name:"Доступность на время",exact:true})});
  const assertCandidates = async () => {
    await expect(table.locator(".compare-profile-name")).toHaveText(fixtures.map(fixture => fixture.name));
    await expect(table.locator(".compare-price-cell")).toHaveText(["от 45 000 ₽", "от 70 000 ₽"]);
  };
  await page.setViewportSize({ width:390, height:844 });
  await page.goto(`/compare?${new URLSearchParams({type:"artist",ids,date:selectedDate})}`);
  await assertCandidates();
  await expect(dayRow.getByRole("cell")).toHaveText([published, published]);
  await page.getByRole("button",{name:"Указать точное время"}).click();
  const startInput = page.getByLabel("Начало (МСК)");
  const endInput = page.getByLabel("Окончание (МСК)");
  const nextInput = page.getByLabel("Дата окончания (если другая)");
  await expect(startInput).toHaveValue("");
  await expect(endInput).toHaveValue("");
  await expect(nextInput).toHaveValue("");
  await startInput.fill("22:00");
  await endInput.fill("01:00");
  const readsBefore = observed.length;
  await page.getByRole("button",{name:"Проверить время"}).click();
  await expect(page.getByRole("alert").filter({hasText:"Окончание"})).toBeVisible();
  expect(observed.length).toBe(readsBefore);
  await expect(page).toHaveURL(url=>!url.searchParams.has("starts_at")&&!url.searchParams.has("ends_at"));

  await nextInput.fill(nextDate);
  const failed = page.waitForResponse(response=>isCompare(response,true,503));
  await page.getByRole("button",{name:"Проверить время"}).click();
  await failed;
  const retry = page.getByRole("button",{name:"Повторить загрузку сравнения"});
  await expect(retry).toBeVisible();
  await expect(startInput).toHaveValue("22:00");
  await expect(endInput).toHaveValue("01:00");
  await expect(nextInput).toHaveValue(nextDate);
  await expect(page).toHaveURL(url=>url.searchParams.get("starts_at")===begins&&url.searchParams.get("ends_at")===ends&&url.searchParams.get("ids")===ids);
  await expect(table).toHaveCount(0);

  failIntervalRead = false;
  const recovered = page.waitForResponse(response=>isCompare(response,true,200));
  await retry.click();
  expect(await (await recovered).json()).toEqual(intervalBaseline);
  await assertCandidates();
  await expect(intervalRow.getByRole("cell")).toHaveText([published, unknown]);
  await expect(dayRow).toHaveCount(0);
  await intervalRow.evaluate(el=>el.scrollIntoView({block:"center",behavior:"instant"}));
  await page.screenshot({path:info.outputPath("compare-interval-actual.png")});

  const cleared = page.waitForResponse(response=>isCompare(response,false,200));
  await page.getByRole("button",{name:"Сбросить время"}).click();
  expect(await (await cleared).json()).toEqual(dayBaseline);
  await expect(page).toHaveURL(url=>url.searchParams.get("date")===selectedDate&&!url.searchParams.has("starts_at")&&!url.searchParams.has("ends_at"));
  await expect(dayRow.getByRole("cell")).toHaveText([published, published]);
  await expect(intervalRow).toHaveCount(0);
  await assertCandidates();
  expect(observed.filter(item=>item.start===begins&&item.end===ends).length).toBeGreaterThanOrEqual(2);
  expect(observed.every(item=>item.type==="artist"&&item.ids===ids&&item.date===selectedDate&&
    ((item.start===null&&item.end===null)||(item.start===begins&&item.end===ends)))).toBe(true);
  expect(browserWrites).toBe(0);
  console.log(JSON.stringify({selectedDate,nextDate,begins,ends,availability:intervalBaseline.columns.map(c=>c.availability_on_interval),browserWrites}));
});
