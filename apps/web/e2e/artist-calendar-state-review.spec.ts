import {expect,test} from "@playwright/test";
import {API_BASE,seedNegotiation,postJson,getJson,register,injectSession} from "./helpers";
import {parseBookerDate} from "../lib/format";

// Real synthetic API setup; only the intentionally injected 503 is mocked.
test("artist calendar owner/viewer read-only review: free, held, unknown, retry",async({browser,request,baseURL},info)=>{
  test.setTimeout(180_000);
  expect(process.env.BOOKER_RUNTIME_ENV).toBe("test");
  expect(process.env.BOOKER_DATABASE_URL).toMatch(/^sqlite:\/\/\/\/tmp\//);
  expect(process.env.BOOKER_PAYMENT_PROVIDER).toBe("stub");
  expect(process.env.BOOKER_EMAIL_PROVIDER).toBe("disabled");
  const api=new URL(API_BASE),web=new URL(baseURL!);
  expect([api.hostname,web.hostname]).toEqual(["127.0.0.1","127.0.0.1"]);
  const future=(days:number)=>{const d=new Date(Date.now()+days*86400000);d.setUTCHours(12,0,0,0);return d;};
  const start=future(10);
  const held=await seedNegotiation(request,{slotStartsAt:start.toISOString(),slotEndsAt:new Date(start.getTime()+3600000).toISOString()});
  await postJson(request,`/offers/${held.offerId}/ack`,held.owner.token,{side:"supplier",quote_id:held.quoteId},held.owner.orgId);
  await postJson(request,`/offers/${held.offerId}/ack`,held.customer.token,{side:"customer",quote_id:held.quoteId},held.customer.orgId);
  await postJson(request,`/bookings/${held.bookingId}/hold`,held.customer.token,{},held.customer.orgId);
  const freeStart=new Date(new Date(held.startsAt).getTime()+2*86400000);
  const free=await postJson<{id:string}>(request,"/slots",held.owner.token,{resource_type:"artist",resource_id:held.artistId,starts_at:freeStart.toISOString(),ends_at:new Date(freeStart.getTime()+3600000).toISOString()},held.owner.orgId);
  const viewer=await register(request,`calendar-review-viewer-${Date.now()}@booker.test`,"Calendar review viewer");
  await postJson(request,`/orgs/${held.owner.orgId}/members`,held.owner.token,{user_id:viewer.user_id,role:"viewer"},held.owner.orgId);
  const path=`/artists/${held.artistId}`;
  type Slot={id:string;status:string;starts_at:string;ends_at:string};
  const baseline=(await getJson<{slots:Slot[]}>(request,path,held.owner.token,held.owner.orgId)).slots;
  expect(baseline.find(s=>s.id===held.slotId)?.status).toBe("held");
  expect(baseline.find(s=>s.id===free.id)?.status).toBe("open");
  const openCount=baseline.filter(s=>s.status==="open"&&parseBookerDate(s.starts_at).getTime()>=Date.now()).length;
  const day=(v:string)=>new Intl.DateTimeFormat("sv-SE",{timeZone:"Europe/Moscow",year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date(v));
  for(const width of [320,390,1440]) for(const account of [{role:"owner",token:held.owner.token},{role:"viewer",token:viewer.token}]){
    const context=await browser.newContext({baseURL,viewport:{width,height:width===1440?900:844},serviceWorkers:"block",reducedMotion:"reduce",proxy:{server:"http://127.0.0.1:9",bypass:"127.0.0.1"}});
    try{
      let fail=false, failedReads=0; const writes:string[]=[];
      await context.route(/^https?:\/\//,route=>{
        const req=route.request(),url=new URL(req.url());
        if(![web.origin,api.origin].includes(url.origin))return route.abort();
        if(url.origin===api.origin&&!["GET","OPTIONS","HEAD"].includes(req.method())){if(url.pathname!=="/analytics/events")writes.push(`${req.method()} ${url.pathname}`);return route.abort();}
        if(fail&&url.origin===api.origin&&url.pathname===path&&req.method()==="GET"){failedReads++;return route.fulfill({status:503,headers:{"Access-Control-Allow-Origin":web.origin},json:{detail:"injected read failure"}});}
        return route.continue();
      });
      const page=await context.newPage();await injectSession(page,account.token,held.owner.orgId);
      await page.goto("/cabinet/performer/calendar");
      const panel=page.getByTestId("performer-calendar-overview"),month=panel.locator(".month-calendar"),summary=panel.locator(".workspace-calendar-summary span").filter({hasText:"Открытых слотов"}).locator("strong");
      await expect(summary).toHaveText(String(openCount));
      const save=async(name:string)=>{expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBe(width);await page.screenshot({path:info.outputPath(`${account.role}-${width}-${name}.png`),fullPage:true});};
      const selected=async(id:string,status:string)=>{
        const dayButton=month.locator(".month-day:not(.adjacent)").and(month.getByRole("button",{name:new RegExp(`^${day(id)}: ${status}`)}));
        for(let i=0;i<4&&!(await dayButton.count());i++)await month.getByRole("button",{name:"Следующий месяц"}).click();
        await expect(dayButton).toBeVisible();await dayButton.focus();await expect(dayButton).toBeFocused();await page.keyboard.press("Enter");await expect(dayButton).toHaveAttribute("aria-pressed","true");
        await expect(month.locator(".month-details .calendar-status-pill")).toHaveText(status);
      };
      await selected(held.startsAt,"Удержание"); await save("held");
      await selected(freeStart.toISOString(),"Свободен"); await save("free");
      const unknown=month.locator(".month-day.status-unknown:not(.adjacent)").first();await unknown.focus();await page.keyboard.press("Enter");await expect(unknown).toHaveAttribute("aria-pressed","true");await expect(month.locator(".month-details-empty")).toContainText("доступность не опубликована");await save("unknown");
      const list=month.getByRole("button",{name:"Список",exact:true});await list.focus();await page.keyboard.press("Enter");await expect(list).toHaveAttribute("aria-pressed","true");await expect(month.locator(".calendar-agenda")).toContainText("Свободен");await save("list");
      const remove=panel.getByRole("button",{name:"Удалить",exact:true});
      if(account.role==="viewer")await expect(remove).toHaveCount(0);else await expect(remove).toHaveCount(openCount > 12?12:openCount);
      const disclosure=page.locator("details#calendar-manage");await disclosure.locator("summary").click();
      if(account.role==="viewer"){await expect(disclosure.getByText("Только просмотр: слоты открывает менеджер.",{exact:true})).toBeVisible();await expect(disclosure.locator("form")).toHaveCount(0);}
      await save("manage");
      fail=true;await page.reload();
      await expect(panel.getByRole("alert")).toContainText("Не удалось загрузить календарь");await expect(summary).toHaveText("—");await expect(month).toHaveCount(0);await save("injected-read-error");
      fail=false;const restored=page.waitForResponse(r=>r.url()===`${API_BASE}${path}`&&r.request().method()==="GET");await panel.getByRole("button",{name:"Повторить загрузку календаря"}).click();expect((await restored).status()).toBe(200);await expect(summary).toHaveText(String(openCount));await expect(month).toBeVisible();await save("recovered");
      expect(failedReads).toBeGreaterThan(0);expect(writes).toEqual([]);
    }finally{await context.close();}
  }
  expect((await getJson<{slots:Slot[]}>(request,path,held.owner.token,held.owner.orgId)).slots).toEqual(baseline);
});
