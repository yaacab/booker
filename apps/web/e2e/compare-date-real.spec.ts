import { expect, test, type APIResponse } from "@playwright/test";
import { API_BASE, DEMO_ACCOUNTS, fetchMe, login } from "./helpers";

const dayMs = 86_400_000;
const rowName = "Доступность на дату";
const published = "Есть опубликованное окно";
const unknown = "Нет подтверждённых данных";

function moscowDateIn(days: number): string {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en", {
    timeZone: "Europe/Moscow", year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(new Date()).map(({ type, value }) => [type, value]));
  return new Date(Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day) + days)).toISOString().slice(0, 10);
}

type CompareResponse = {
  availability_date?: string;
  detail_fields: string[];
  columns: { id: string; honorarium_hint: string; availability_on_date?: "published_open" | "unknown" }[];
};

async function successful(response: APIResponse, label: string) {
  expect(response.ok(), `${label}: HTTP ${response.status()}`).toBe(true);
  return response.json();
}

test("real public compare confirms Moscow date conservatively, retries, and clears only the date", async ({ page, request, baseURL }, info) => {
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
    throw new Error("Compare date fixture requires separately isolated loopback test SQLite, token cache, uploads and disabled delivery");
  }

  // Both candidates have owner-attested media and real positive calendar entries.
  // The same 00:30 MSK window lies on the previous UTC date. Only the first
  // owner's confirmed calendar horizon spans the selected Moscow day in full.
  const selectedDate = moscowDateIn(40);
  const nearDate = moscowDateIn(14);
  const artist = await login(request, DEMO_ACCOUNTS.artist);
  const admin = await login(request, DEMO_ACCOUNTS.admin);
  const org = (await fetchMe(request, artist.token)).organizations.find(item => item.kind === "artist");
  if (!org) throw new Error("Missing isolated demo artist workspace");
  const headers = { Authorization: `Bearer ${artist.token}`, "X-Booker-Org": org.id };
  const fixtures = [
    { name:"Synthetic Compare Date Open", amounts:[65000,45000], horizon:90 },
    { name:"Synthetic Compare Date Unknown", amounts:[90000,70000], horizon:35 },
  ];
  const candidateIds: string[] = [];
  for (const fixture of fixtures) {
    const profile = await successful(await request.post(`${API_BASE}/artists`, {
      headers, data: { organization_id: org.id, name: fixture.name, category: "dj", city: "Москва" },
    }), "create synthetic artist");
    const id = profile.id as string;
    expect(id).toBeTruthy();
    candidateIds.push(id);
    for (const date of [nearDate, selectedDate]) {
      const start = new Date(`${date}T00:30:00+03:00`);
      const slot = await successful(await request.post(`${API_BASE}/slots`, { headers, data: {
        resource_type: "artist", resource_id: id, starts_at: start.toISOString(), ends_at: new Date(start.getTime() + 2 * 3_600_000).toISOString(),
      }}), "create synthetic open slot");
      expect(slot.status).toBe("open");
    }
    for (const amount of fixture.amounts) await successful(await request.post(`${API_BASE}/artists/${id}/tariffs`, {
      headers, data: { title:`Synthetic tariff ${amount}`, honorarium_rub:amount },
    }), "create positive synthetic tariff");
    await successful(await request.post(`${API_BASE}/admin/verifications`, {
      headers: { Authorization: `Bearer ${admin.token}` },
      data: { target_type:"artist", target_id:id, approve:true, notes:"Synthetic date comparison fixture" },
    }), "approve synthetic profile");
    await successful(await request.put(`${API_BASE}/artists/${id}/publication-evidence`, {headers,data:{
      media_url:"/design/puzzle-dj.png", media_source_url:"/design/puzzle-dj.png", media_rights_status:"owned", rights_attested:true,
      calendar_confirmed_through:new Date(Date.now() + fixture.horizon * dayMs).toISOString(),
    }}), "record synthetic publication evidence");
    await successful(await request.put(`${API_BASE}/artists/${id}/publication`, {
      headers,data:{enabled:true,state_version:0},
    }), "publish synthetic profile");
  }
  const ids = candidateIds.join(",");
  const prices = ["от 45 000 ₽", "от 70 000 ₽"];
  const baseline = await successful(await request.get(`${API_BASE}/compare?${new URLSearchParams({target_type:"artist",ids})}`), "real undated compare") as CompareResponse;
  expect(baseline.availability_date).toBeUndefined();
  expect(baseline.detail_fields).toEqual(["formats","travel_ok","review_count"]);
  expect(baseline.columns.map(column => column.id)).toEqual(candidateIds);
  expect(baseline.columns.map(column => column.honorarium_hint)).toEqual(prices);
  expect(baseline.columns.every(column => column.availability_on_date === undefined)).toBe(true);

  let failDatedRead = true;
  let browserWrites = 0;
  const observed: {ids:string|null;type:string|null;date:string|null}[] = [];
  await page.emulateMedia({reducedMotion:"reduce"});
  await page.route(url => url.protocol === "http:" || url.protocol === "https:", async route => {
    const req=route.request(); const url=new URL(req.url());
    if (url.origin !== api.origin && url.origin !== web.origin) return route.abort();
    if (!["GET","OPTIONS"].includes(req.method())) { browserWrites++; return route.abort(); }
    if (url.origin === api.origin && url.pathname === "/compare" && req.method() === "GET") {
      const date=url.searchParams.get("date");
      observed.push({ids:url.searchParams.get("ids"),type:url.searchParams.get("target_type"),date});
      if (date === selectedDate && failDatedRead) return route.fulfill({status:503,json:{detail:"Synthetic temporary read failure"},headers:{"Access-Control-Allow-Origin":web.origin}});
    }
    return route.continue();
  });
  const isCompare = (response: {url():string;status():number}, date:string|null, status:number) => {
    const url = new URL(response.url());
    return url.origin === api.origin && url.pathname === "/compare" && url.searchParams.get("date") === date && response.status() === status;
  };
  const table = page.getByRole("table");
  const dateRow = page.getByRole("row").filter({has:page.getByRole("rowheader",{name:rowName})});
  const selectedInput = page.getByLabel("Дата события (МСК)");
  const retry = page.getByRole("button",{name:"Повторить загрузку сравнения"});
  const assertCandidates = async () => {
    await expect(table.locator(".compare-profile-name")).toHaveText(fixtures.map(fixture=>fixture.name));
    await expect(table.locator(".compare-price-cell")).toHaveText(prices);
    await expect(table.getByRole("rowheader",{name:"Отзывы"})).toBeVisible();
  };
  await page.setViewportSize({width:390,height:844});
  await page.goto(`/compare?${new URLSearchParams({type:"artist",ids})}`);
  await assertCandidates();
  await expect(selectedInput).toHaveValue("");
  await expect(dateRow).toHaveCount(0);
  const failed = page.waitForResponse(response => isCompare(response,selectedDate,503));
  await selectedInput.fill(selectedDate);
  await page.getByRole("button",{name:"Проверить дату"}).click();
  await failed;
  await expect(retry).toBeVisible();
  await expect(selectedInput).toHaveValue(selectedDate);
  await expect(page).toHaveURL(url=>url.searchParams.get("date")===selectedDate&&url.searchParams.get("ids")===ids);
  await expect(dateRow).toHaveCount(0);
  await expect(table).toHaveCount(0);
  await page.screenshot({path:info.outputPath("compare-date-retry.png")});

  failDatedRead=false;
  const recovered = page.waitForResponse(response=>isCompare(response,selectedDate,200));
  await retry.click();
  const dated = await (await recovered).json() as CompareResponse;
  expect(dated.availability_date).toBe(selectedDate);
  expect(dated.detail_fields).toEqual([...baseline.detail_fields,"availability_on_date"]);
  expect(dated.columns.map(column=>column.id)).toEqual(candidateIds);
  expect(dated.columns.map(column=>column.availability_on_date)).toEqual(["published_open","unknown"]);
  expect(dated.columns.map(column=>column.honorarium_hint)).toEqual(prices);
  await assertCandidates();
  await expect(dateRow.getByRole("cell")).toHaveText([published,unknown]);
  await expect(page.getByText("Опубликованное окно не гарантирует бронь; отсутствие данных не означает занятость.",{exact:false})).toBeVisible();
  await expect(selectedInput).toHaveValue(selectedDate);
  await dateRow.evaluate(el=>el.scrollIntoView({block:"center",behavior:"instant"}));
  await page.screenshot({path:info.outputPath("compare-date-available.png")});

  const cleared = page.waitForResponse(response=>isCompare(response,null,200));
  await page.getByRole("button",{name:"Сбросить дату"}).click();
  const afterClear = await (await cleared).json() as CompareResponse;
  expect(afterClear).toEqual(baseline);
  await expect(page).toHaveURL(url=>!url.searchParams.has("date")&&url.searchParams.get("ids")===ids&&url.searchParams.get("type")==="artist");
  await expect(selectedInput).toHaveValue("");
  await expect(dateRow).toHaveCount(0);
  await assertCandidates();
  expect(observed.filter(item=>item.date===selectedDate).length).toBeGreaterThanOrEqual(2);
  expect(observed.every(item=>item.ids===ids&&item.type==="artist"&&(item.date===null||item.date===selectedDate))).toBe(true);
  expect(browserWrites).toBe(0);
  await page.screenshot({path:info.outputPath("compare-date-cleared.png")});
  console.log(JSON.stringify({selectedDate,moscowWindowStartUtc:new Date(`${selectedDate}T00:30:00+03:00`).toISOString(),availability:dated.columns.map(column=>column.availability_on_date),prices,observedDates:observed.map(item=>item.date),browserWrites}));
});
