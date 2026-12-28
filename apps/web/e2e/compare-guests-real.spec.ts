import { expect, test, type APIResponse } from "@playwright/test";
import { API_BASE, DEMO_ACCOUNTS, fetchMe, login } from "./helpers";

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

test("real owner venue guest fit requires the same available hall and preserves explicit time on retry and clear", async ({ page, request, baseURL }, info) => {
  test.setTimeout(120_000);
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
    throw new Error("Compare guest fixture requires isolated loopback test SQLite, token cache, uploads and disabled delivery");
  }

  const selectedDate = moscowDateIn(40);
  const nextDate = moscowDateIn(41);
  const nearDate = moscowDateIn(14);
  const startsAt = `${selectedDate}T22:00:00+03:00`;
  const endsAt = `${nextDate}T01:00:00+03:00`;
  const canonical = (value: string) => new Date(value).toISOString().replace(".000Z", "Z");
  const venueOwner = await login(request, DEMO_ACCOUNTS.venue);
  const admin = await login(request, DEMO_ACCOUNTS.admin);
  const org = (await fetchMe(request, venueOwner.token)).organizations.find(item => item.kind === "venue");
  if (!org) throw new Error("Missing isolated demo venue workspace");
  const headers = { Authorization: `Bearer ${venueOwner.token}`, "X-Booker-Org": org.id };

  // First: fitting main hall has the requested window. Second: fitting main
  // hall has only a different day's slot, while small hall has this window.
  // Third: two 40-seat halls do not combine into a 70-seat space.
  const fixtures = [
    { name: "Synthetic Guest Same Hall", capacities: [80, 40], selected: [true, false], price: 80000 },
    { name: "Synthetic Guest Other Hall", capacities: [80, 40], selected: [false, true], price: 90000 },
    { name: "Synthetic Guest No Sum", capacities: [40, 40], selected: [true, true], price: 100000 },
  ];
  const ids: string[] = [];
  const allHallIds: string[] = [];
  for (const fixture of fixtures) {
    const venue = await successful(await request.post(`${API_BASE}/venues`, {headers,data:{
      organization_id: org.id, name: fixture.name, city: "Москва", capacity: fixture.capacities[0],
    }}), "create synthetic owner venue");
    const id = venue.id as string;
    ids.push(id);
    const extra = await successful(await request.post(`${API_BASE}/venues/${id}/halls`, {headers,data:{
      name: "Synthetic second hall", capacity: fixture.capacities[1],
    }}), "create synthetic second hall");
    const halls = [venue.hall_id as string, extra.id as string];
    allHallIds.push(...halls);
    for (let i = 0; i < halls.length; i++) {
      const ranges = [[`${nearDate}T18:00:00+03:00`, `${nearDate}T20:00:00+03:00`]];
      if (fixture.selected[i]) ranges.push([startsAt, endsAt]);
      for (const [start, end] of ranges) {
        const slot = await successful(await request.post(`${API_BASE}/slots`, {headers,data:{
          resource_type:"hall", resource_id:halls[i], starts_at:canonical(start), ends_at:canonical(end),
        }}), "create synthetic hall calendar window");
        expect(slot.status).toBe("open");
      }
    }
    await successful(await request.post(`${API_BASE}/admin/verifications`, {
      headers: { Authorization: `Bearer ${admin.token}` },
      data: { target_type:"venue", target_id:id, approve:true, notes:"Synthetic guest comparison fixture" },
    }), "approve synthetic venue");
    await successful(await request.post(`${API_BASE}/venues/${id}/tariffs`, {headers,data:{
      title:"Synthetic venue tariff", honorarium_rub:fixture.price,
    }}), "create positive synthetic tariff");
    await successful(await request.put(`${API_BASE}/venues/${id}/photos`, {headers,data:{
      photo_url:"/design/puzzle-venue.png", photo_source_url:"/design/puzzle-venue.png",
      photo_rights_status:"owned", rights_attested:true, sort_order:0,
    }}), "record synthetic venue photo");
    await successful(await request.put(`${API_BASE}/venues/${id}/publication-evidence`, {headers,data:{
      calendar_confirmed_through:new Date(Date.now()+90*86_400_000).toISOString(),
    }}), "record synthetic publication evidence");
    await successful(await request.put(`${API_BASE}/venues/${id}/publication`, {headers,data:{
      enabled:true, state_version:0,
    }}), "publish synthetic owner venue");
  }

  const selection = {target_type:"venue",ids:ids.join(",")};
  const count = {guest_count:"70"};
  const day = {date:selectedDate};
  const interval = {...day,starts_at:startsAt,ends_at:endsAt};
  const getComparison = async (params:Record<string,string>, label:string) => successful(
    await request.get(`${API_BASE}/compare?${new URLSearchParams({...selection,...params})}`), label,
  );
  const recorded = await getComparison(count, "actual count-only comparison");
  expect(recorded.guest_count).toBe(70);
  expect(recorded.columns.map((column:{guest_fit:string})=>column.guest_fit)).toEqual(["recorded_fit","recorded_fit","unknown"]);
  expect(recorded.columns.map((column:{capacity:number})=>column.capacity)).toEqual([80,80,40]);
  expect(recorded.availability_date).toBeUndefined();
  const dated = await getComparison({...day,...count},"actual guest day comparison");
  const timed = await getComparison({...interval,...count},"actual guest interval comparison");
  for (const combined of [dated,timed]) {
    expect(combined.guest_count).toBe(70);
    expect(combined.availability_date).toBe(selectedDate);
    expect(combined.detail_fields).toContain("guest_fit");
    expect(combined.detail_fields).not.toContain("availability_on_date");
    expect(combined.detail_fields).not.toContain("availability_on_interval");
    expect(combined.columns.map((column:{guest_fit:string})=>column.guest_fit)).toEqual(["published_fit","unknown","unknown"]);
    expect(allHallIds.every(id=>!JSON.stringify(combined).includes(id))).toBe(true);
  }
  expect(timed.availability_starts_at).toBe(canonical(startsAt));
  expect(timed.availability_ends_at).toBe(canonical(endsAt));
  const anyHall = await getComparison(interval,"actual interval without guest count");
  expect(anyHall.columns.map((column:{availability_on_interval:string})=>column.availability_on_interval)).toEqual(["published_open","published_open","published_open"]);
  const anyHallDay = await getComparison(day,"actual day without guest count");
  expect(anyHallDay.columns.map((column:{availability_on_date:string})=>column.availability_on_date)).toEqual(["published_open","published_open","published_open"]);

  let failCombinedInterval = true;
  let browserWrites = 0;
  const observed:{ids:string|null;type:string|null;date:string|null;start:string|null;end:string|null;count:string|null}[]=[];
  await page.emulateMedia({reducedMotion:"reduce"});
  await page.route(url=>url.protocol==="http:"||url.protocol==="https:", async route=>{
    const req=route.request(),url=new URL(req.url());
    if(url.origin!==api.origin&&url.origin!==web.origin)return route.abort();
    if(!["GET","OPTIONS"].includes(req.method())){browserWrites++;return route.abort();}
    if(url.origin===api.origin&&url.pathname==="/compare"&&req.method()==="GET"){
      const tuple={ids:url.searchParams.get("ids"),type:url.searchParams.get("target_type"),
        date:url.searchParams.get("date"),start:url.searchParams.get("starts_at"),end:url.searchParams.get("ends_at"),count:url.searchParams.get("guest_count")};
      observed.push(tuple);
      if(tuple.count==="70"&&tuple.start===startsAt&&tuple.end===endsAt&&failCombinedInterval)
        return route.fulfill({status:503,json:{detail:"Synthetic temporary guest interval failure"},headers:{"Access-Control-Allow-Origin":web.origin}});
    }
    return route.continue();
  });
  const match = (response:{url():string;status():number}, expected:Record<string,string>, status:number) => {
    const url=new URL(response.url());
    return url.origin===api.origin&&url.pathname==="/compare"&&response.status()===status&&
      ["date","starts_at","ends_at","guest_count"].every(key=>url.searchParams.get(key)===(expected[key]??null));
  };
  const guestRow = page.getByRole("row").filter({has:page.getByRole("rowheader",{name:"Зал на выбранное число гостей",exact:true})});
  const dayRow = page.getByRole("row").filter({has:page.getByRole("rowheader",{name:"Доступность на дату",exact:true})});
  const timeRow = page.getByRole("row").filter({has:page.getByRole("rowheader",{name:"Доступность на время",exact:true})});
  const table=page.getByRole("table");
  const unavailable="Нет подтверждённых данных";
  const fit="Есть опубликованное окно в зале на 70 гостей";
  const recordedFit="В карточке есть зал на 70 гостей";
  const comparePath=(params:Record<string,string>)=>`/compare?${new URLSearchParams({type:"venue",ids:ids.join(","),...params})}`;
  const assertCandidates=async()=>{
    await expect(table.locator(".compare-profile-name")).toHaveText(fixtures.map(f=>f.name));
    await expect(table.locator(".compare-price-cell")).toHaveText(["от 80 000 ₽","от 90 000 ₽","от 100 000 ₽"]);
  };
  await page.setViewportSize({width:390,height:844});
  await page.goto(comparePath(count));
  await assertCandidates();
  await expect(guestRow.getByRole("cell")).toHaveText([recordedFit,recordedFit,unavailable]);
  await expect(dayRow).toHaveCount(0);await expect(timeRow).toHaveCount(0);
  await page.getByLabel("Дата события (МСК)").fill(selectedDate);
  const dayRead=page.waitForResponse(response=>match(response,{...day,...count},200));
  await page.getByRole("button",{name:"Проверить дату"}).click();
  expect(await (await dayRead).json()).toEqual(dated);
  await expect(guestRow.getByRole("cell")).toHaveText([fit,unavailable,unavailable]);
  await expect(dayRow).toHaveCount(0);await expect(timeRow).toHaveCount(0);

  await page.getByRole("button",{name:"Указать точное время"}).click();
  await page.getByLabel("Начало (МСК)").fill("22:00");
  await page.getByLabel("Окончание (МСК)").fill("01:00");
  await page.getByLabel("Дата окончания (если другая)").fill(nextDate);
  const failed=page.waitForResponse(response=>match(response,{...interval,...count},503));
  await page.getByRole("button",{name:"Проверить время"}).click();await failed;
  const retry=page.getByRole("button",{name:"Повторить загрузку сравнения"});
  await expect(retry).toBeVisible();
  await expect(table).toHaveCount(0);
  await expect(page.getByLabel("Количество гостей")).toHaveValue("70");
  await expect(page.getByLabel("Начало (МСК)")).toHaveValue("22:00");
  await expect(page.getByLabel("Окончание (МСК)")).toHaveValue("01:00");
  await expect(page.getByLabel("Дата окончания (если другая)")).toHaveValue(nextDate);
  failCombinedInterval=false;
  const recovered=page.waitForResponse(response=>match(response,{...interval,...count},200));
  await retry.click();expect(await (await recovered).json()).toEqual(timed);
  await assertCandidates();
  await expect(guestRow.getByRole("cell")).toHaveText([fit,unavailable,unavailable]);
  await expect(dayRow).toHaveCount(0);await expect(timeRow).toHaveCount(0);
  await expect(page.getByText("Вместимость указана в карточке зала и не гарантирует фактическую рассадку или бронирование.",{exact:false})).toBeVisible();
  await guestRow.evaluate(el=>el.scrollIntoView({block:"center",behavior:"instant"}));
  await page.screenshot({path:info.outputPath("compare-guests-real.png")});

  const cleared=page.waitForResponse(response=>match(response,interval,200));
  await page.getByRole("button",{name:"Сбросить число гостей"}).click();
  expect(await (await cleared).json()).toEqual(anyHall);
  await expect(page).toHaveURL(u=>!u.searchParams.has("guest_count")&&u.searchParams.get("date")===selectedDate&&u.searchParams.get("starts_at")===startsAt&&u.searchParams.get("ends_at")===endsAt);
  await expect(guestRow).toHaveCount(0);
  await expect(timeRow.getByRole("cell")).toHaveText(["Есть опубликованное окно","Есть опубликованное окно","Есть опубликованное окно"]);
  await page.goto(comparePath({...day,...count}));
  await expect(guestRow.getByRole("cell")).toHaveText([fit,unavailable,unavailable]);
  const clearedDay=page.waitForResponse(response=>match(response,day,200));
  await page.getByRole("button",{name:"Сбросить число гостей"}).click();
  expect(await (await clearedDay).json()).toEqual(anyHallDay);
  await expect(page).toHaveURL(u=>u.searchParams.get("date")===selectedDate&&!u.searchParams.has("guest_count"));
  await expect(dayRow.getByRole("cell")).toHaveText(["Есть опубликованное окно","Есть опубликованное окно","Есть опубликованное окно"]);
  expect(observed.filter(item=>item.count==="70"&&item.start===startsAt&&item.end===endsAt).length).toBeGreaterThanOrEqual(2);
  expect(observed.every(item=>item.ids===selection.ids&&item.type==="venue")).toBe(true);
  expect(browserWrites).toBe(0);
  console.log(JSON.stringify({selectedDate,nextDate,guestCount:70,combined:timed.columns.map((c:{guest_fit:string})=>c.guest_fit),browserWrites}));
});
