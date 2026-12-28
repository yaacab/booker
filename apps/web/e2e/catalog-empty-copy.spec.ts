import { expect, test } from "@playwright/test";
import { API_BASE, DEMO_ACCOUNTS, fetchMe, login } from "./helpers";

test("actual isolated catalogue distinguishes filtered zero, dated zero and implicit Moscow scope", async ({ page, request, baseURL }, info) => {
  test.setTimeout(90_000);
  const api = new URL(API_BASE), web = new URL(baseURL!);
  const isolated = (url: URL, ordinaryPort: string) => url.protocol === "http:" && url.hostname === "127.0.0.1" && !!url.port && url.port !== ordinaryPort;
  if (process.env.BOOKER_RUNTIME_ENV !== "test" || process.env.BOOKER_ALLOW_DEMO_SEED !== "1" ||
      !process.env.BOOKER_DATABASE_URL?.startsWith("sqlite:////tmp/") ||
      !process.env.BOOKER_UPLOAD_DIR?.startsWith("/tmp/") ||
      !process.env.BOOKER_E2E_TOKEN_CACHE?.startsWith("/tmp/") ||
      process.env.BOOKER_PAYMENT_PROVIDER !== "stub" || process.env.BOOKER_EMAIL_PROVIDER !== "disabled" ||
      (process.env.BOOKER_SMS_PROVIDER || "disabled") !== "disabled" || (process.env.BOOKER_PUSH_PROVIDER || "disabled") !== "disabled" ||
      !isolated(api,"8000") || !isolated(web,"3000") || api.origin===web.origin || process.env.BOOKER_CORS_ORIGINS !== web.origin)
    throw new Error("Catalog copy fixture requires isolated loopback test SQLite, cache, uploads and disabled delivery");
  await page.emulateMedia({ reducedMotion:"reduce" });
  const apiWrites:string[]=[];
  const otherBlockedWrites:string[]=[];
  await page.route(url=>url.protocol==="http:"||url.protocol==="https:", route=>{
    const req=route.request(),url=new URL(req.url());
    if(url.origin!==api.origin&&url.origin!==web.origin)return route.abort();
    if(!["GET","OPTIONS"].includes(req.method())) {
      (url.origin===api.origin?apiWrites:otherBlockedWrites).push(`${req.method()} ${url.pathname}`);
      return route.abort();
    }
    return route.continue();
  });

  async function readItems(path:string) {
    const res=await request.get(API_BASE+path);
    expect(res.ok(), `${path}: HTTP ${res.status()}`).toBe(true);
    return res.json();
  }
  const search="/catalog/search-page?kind=artist&limit=24";
  const baseline=await readItems(search);
  expect(baseline.items.length).toBeGreaterThan(0);
  expect((await readItems(search+"&city="+encodeURIComponent("Москва"))).items).toEqual(baseline.items);
  expect((await readItems(search+"&city="+encodeURIComponent("Казань"))).items).toEqual([]);
  // The isolated standard fixture publishes only the owner-controlled DJ Nova.
  // Fail before changing anything if the fixture's scope is different.
  expect(baseline.has_more).toBe(false);
  expect(baseline.items.map((item:{name:string})=>item.name)).toEqual(["DJ Nova"]);
  expect((await readItems(search+"&budget_max=1")).items).toEqual([]);
  expect((await readItems("/services/public")).items.length).toBeGreaterThan(0);
  expect((await readItems("/services/public?budget_max=1")).items).toEqual([]);
  const futureDay=new Date(Date.now()+365*86_400_000).toISOString().slice(0,10);
  const datedQuery="&date="+encodeURIComponent(futureDay+"T00:00:00+03:00");
  expect((await readItems(search+datedQuery)).items).toEqual([]);
  const knownDay=baseline.items[0].search_date || new Intl.DateTimeFormat("en-CA",{timeZone:"Europe/Moscow",year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date(baseline.items[0].next_open_at));
  const knownDated="&date="+encodeURIComponent(knownDay+"T00:00:00+03:00");
  expect((await readItems(search+knownDated)).items.length).toBeGreaterThan(0);
  expect((await readItems(search+knownDated+"&budget_max=1")).items).toEqual([]);
  const main=page.locator("main.catalog-reference");
  const cards=main.locator(".catalog-result");
  const empty=main.locator("article.card.empty");
  for(const viewport of [{width:390,height:844},{width:1440,height:900}]){
    await page.setViewportSize(viewport);
    await page.goto("/search?kind=artist");
    await expect(cards).toHaveCount(baseline.items.length);
    await expect(main.locator("#catalog-search-city")).toHaveValue("");
    await expect(main.locator("#catalog-search-city")).toHaveAttribute("placeholder","Москва");
    await expect(main.locator(".catalog-query-summary")).toContainText("Москва");
    await expect(main.locator(".catalog-query-summary")).not.toContainText("Все города");
    await page.screenshot({path:info.outputPath(`default-${viewport.width}.png`)});
    await page.getByLabel("Бюджет в быстром поиске").fill("1");
    await page.getByRole("button",{name:"Найти",exact:true}).click();
    await expect(page).toHaveURL(url=>url.searchParams.get("budget_max")==="1");
    await expect(cards).toHaveCount(0);
    await expect(main.locator(".catalog-count")).toContainText("0 вариантов");
    await page.screenshot({path:info.outputPath(`filtered-budget-${viewport.width}.png`)});
    await expect(empty.getByRole("heading")).toHaveText("По этим условиям артисты не найдены");
    await expect(empty).not.toContainText("Это не из‑за города или бюджета");
    await expect(main.getByLabel("Бюджет в быстром поиске")).toHaveValue("1");
    if(viewport.width<768)await main.locator(".filter-toggle").click();
    await main.getByRole("link",{name:"Сбросить фильтры"}).click();
    await expect(cards).toHaveCount(baseline.items.length);
    await expect(main.getByLabel("Бюджет в быстром поиске")).toHaveValue("");
    await page.goto(`/search?kind=artist&date=${futureDay}`);
    await expect(empty.getByRole("heading")).toHaveText("На выбранную дату в Москве свободных вариантов нет");
    await expect(empty).not.toContainText("каталог пуст целиком");
    await page.screenshot({path:info.outputPath(`dated-empty-${viewport.width}.png`)});
    await page.goto("/search?kind=artist&city="+encodeURIComponent("Казань"));
    await expect(cards).toHaveCount(0);
    await expect(main.getByRole("heading",{name:"Пилотный каталог работает в Москве",exact:true})).toBeVisible();
    await expect(main.getByRole("heading",{name:"По этим условиям артисты не найдены",exact:true})).toBeVisible();
    await expect(main.locator("#catalog-search-city")).toHaveValue("Казань");
    await expect(main.locator(".catalog-query-summary")).toContainText("Казань");
    await page.screenshot({path:info.outputPath(`explicit-city-empty-${viewport.width}.png`)});
    await page.goto(`/search?kind=artist&date=${knownDay}&budget_max=1`);
    await expect(cards).toHaveCount(0);
    await expect(empty.getByRole("heading")).toHaveText("По этим условиям на выбранную дату артисты не найдены");
    await page.screenshot({path:info.outputPath(`dated-filtered-${viewport.width}.png`)});
    await page.goto(`/search?kind=service&date=${knownDay}&budget_max=1`);
    await expect(empty.getByRole("heading")).toHaveText("По этим условиям услуги не найдены");
    await expect(main.getByLabel("Дата события",{exact:true})).toHaveValue(knownDay);
    await expect(main.locator("#catalog-search-city")).toHaveAttribute("placeholder","Все города");
    await expect(main.locator(".catalog-query-summary")).toContainText("Все города");
    await page.screenshot({path:info.outputPath(`service-empty-${viewport.width}.png`)});
  }
  // Actual API Moscow zero: temporarily switch off the single seeded,
  // verified owner-controlled profile in this disposable fixture and restore.
  const owner=await login(request,DEMO_ACCOUNTS.artist);
  const org=(await fetchMe(request,owner.token)).organizations.find(item=>item.kind==="artist"&&item.role==="owner");
  expect(org).toBeDefined();
  const id=baseline.items[0].id,headers={Authorization:`Bearer ${owner.token}`,"X-Booker-Org":org!.id};
  const detail=await request.get(`${API_BASE}/artists/${id}`,{headers});
  expect(detail.ok()).toBe(true);
  const profile=await detail.json();
  expect(profile.name).toBe("DJ Nova");
  expect(profile.publication_enabled).toBe(true);
  const togglePath=`${API_BASE}/artists/${id}/publication`;
  const off=await request.put(togglePath,{headers,data:{enabled:false,state_version:profile.publication_state_version}});
  expect(off.ok()).toBe(true);
  const offState=await off.json();
  try {
    expect(offState.enabled).toBe(false);
    expect((await readItems(search)).items).toEqual([]);
    expect((await readItems(search+"&city="+encodeURIComponent("Москва"))).items).toEqual([]);
    for(const width of [390,1440]){
      await page.setViewportSize({width,height:width===390?844:900});
      await page.goto("/search?kind=artist");
      await expect(cards).toHaveCount(0);
      await expect(empty.getByRole("heading")).toHaveText("В каталоге пока нет доступных артистов в Москве");
      await expect(empty).not.toContainText("Это не из‑за города или бюджета");
      await expect(page.locator("#catalog-search-city")).toHaveValue("");
      await page.screenshot({path:info.outputPath(`implicit-moscow-empty-${width}.png`)});
    }
  } finally {
    const on=await request.put(togglePath,{headers,data:{enabled:true,state_version:offState.state_version}});
    expect(on.ok(),"restore isolated fixture publication").toBe(true);
  }
  expect((await readItems(search)).items.map((item:{id:string})=>item.id)).toEqual([id]);
  console.log(JSON.stringify({apiWrites,otherBlockedWrites}));
  expect(apiWrites).toEqual([]);
});
