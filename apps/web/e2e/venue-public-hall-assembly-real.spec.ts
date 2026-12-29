import {expect,test} from "@playwright/test";
import {execFileSync} from "node:child_process";
import {API_BASE,DEMO_ACCOUNTS,login,register,postJson,getJson} from "./helpers";
import {formatClock,moscowDate} from "../lib/format";
const KEY="booker.eventStudioMapDraft";
type Venue={id:string;name:string;halls:{id:string;name:string;capacity:number}[];slots:{id:string;hall_id:string;hall:string;status:string;starts_at:string;ends_at:string}[];publication_enabled?:boolean;publication_eligible?:boolean;publication_reason_codes?:string[]};

test("actual published venue guest hall identity reaches constructor and survives reload",async({browser,request,baseURL},info)=>{
  test.setTimeout(180_000);
  expect(process.env.BOOKER_RUNTIME_ENV).toBe("test");expect(process.env.BOOKER_DATABASE_URL).toMatch(/^sqlite:\/\/\/\/tmp\//);
  expect(process.env.BOOKER_PAYMENT_PROVIDER).toBe("stub");expect(process.env.BOOKER_EMAIL_PROVIDER).toBe("disabled");
  const api=new URL(API_BASE),web=new URL(baseURL!);expect([api.hostname,web.hostname]).toEqual(["127.0.0.1","127.0.0.1"]);
  const admin=await login(request,DEMO_ACCOUNTS.admin);
  const suffix=Date.now();
  async function make(name:string,capacity:number,duplicate:boolean){
    const owner=await register(request,`hall-guest-${name}-${suffix}@booker.test`,"Synthetic venue owner");
    const org=await postJson<{id:string}>(request,"/orgs",owner.token,{name:`Зал ${name} · тест`,kind:"venue",city:"Москва"});
    const venue=await postJson<{id:string;hall_id:string}>(request,"/venues",owner.token,{organization_id:org.id,name:`Площадка ${name} · тест`,city:"Москва",capacity},org.id);
    const path=`/venues/${venue.id}`,headers={Authorization:`Bearer ${owner.token}`,"X-Booker-Org":org.id};
    const second=duplicate?await postJson<{id:string}>(request,`${path}/halls`,owner.token,{name:"Основной зал",capacity:120},org.id):null;
    const slots=[];for(const [i,id] of [venue.hall_id,...(second?[second.id]:[])].entries()){
      const at=new Date(Date.now()+(10+i*2)*86400000);at.setUTCHours(12+i*4,0,0,0);
      slots.push(await postJson<{id:string}>(request,"/slots",owner.token,{resource_type:"hall",resource_id:id,starts_at:at.toISOString(),ends_at:new Date(at.getTime()+3600000).toISOString()},org.id));
    }
    await postJson(request,`${path}/tariffs`,owner.token,{title:"Тестовая аренда",honorarium_rub:80000},org.id);
    await postJson(request,"/admin/verifications",admin.token,{target_type:"venue",target_id:venue.id,approve:true,notes:"Isolated synthetic venue hall review"});
    for(const response of [await request.put(`${API_BASE}${path}/photos`,{headers,data:{photo_url:"/design/puzzle-venue.png",photo_source_url:"/design/puzzle-venue.png",photo_rights_status:"owned",rights_attested:true,sort_order:0}}),await request.put(`${API_BASE}${path}/publication-evidence`,{headers,data:{calendar_confirmed_through:new Date(Date.now()+90*86400000).toISOString()}})])await expect(response).toBeOK();
    expect((await request.get(`${API_BASE}${path}`)).status()).toBe(404);
    return {owner,org,venue,path,headers,second,slots};
  }
  const multi=await make("multi",20,true),single=await make("single",80,false),draft=await make("draft",30,false);
  for(const item of [multi,single]){await expect(await request.put(`${API_BASE}${item.path}/publication`,{headers:item.headers,data:{enabled:true,state_version:0}})).toBeOK();}
  const guest=async(path:string)=>{const res=await request.get(`${API_BASE}${path}`);await expect(res).toBeOK();return await res.json() as Venue;};
  const many=await guest(multi.path),one=await guest(single.path);
  expect(many.halls).toEqual(expect.arrayContaining([{id:multi.venue.hall_id,name:"Основной зал",capacity:20},{id:multi.second!.id,name:"Основной зал",capacity:120}]));
  expect(many.slots.map(s=>s.hall_id)).toEqual(expect.arrayContaining([multi.venue.hall_id,multi.second!.id]));expect(new Set(many.slots.map(s=>s.starts_at)).size).toBe(2);
  expect(one.halls).toHaveLength(1);
  // Retain a separate draft that cannot be public, with one approved profile intentionally unpublished.
  expect((await request.get(`${API_BASE}${draft.path}`)).status()).toBe(404);
  for(const width of [320,390,1440]) for(const item of [multi,single]){
    const target=item===multi?multi.second!.id:single.venue.hall_id;
    const receipt=item===multi?many:one;
    const context=await browser.newContext({baseURL,viewport:{width,height:width===1440?900:844},serviceWorkers:"block",reducedMotion:"reduce",proxy:{server:"http://127.0.0.1:9",bypass:"127.0.0.1"}});
    try{
      const writes:string[]=[];let guestReads=0;
      await context.route(/^https?:\/\//,route=>{const req=route.request(),u=new URL(req.url());if(![web.origin,api.origin].includes(u.origin))return route.abort();if(u.origin===api.origin&&!["GET","OPTIONS","HEAD"].includes(req.method())){if(u.pathname!=="/analytics/events")writes.push(`${req.method()} ${u.pathname}`);return route.abort();}if(u.origin===api.origin&&u.pathname===item.path&&req.method()==="GET"){expect(req.headers().authorization).toBeUndefined();guestReads++;}return route.continue();});
      const page=await context.newPage();await page.goto(item.path);await expect(page.locator("main.venue-profile-reference h1")).toContainText(receipt.name);
      const panel=page.locator("#profile-booking"),selector=panel.getByRole("combobox",{name:"Зал"});
      const save=async(name:string)=>{expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBe(width);await page.screenshot({path:info.outputPath(`${item===multi?"multi":"single"}-${width}-${name}.png`),fullPage:true});};
      if(item===multi){await expect(selector.locator("option")).toHaveCount(2);await selector.selectOption(target);await expect(selector).toHaveValue(target);}else await expect(selector).toHaveCount(0);
      const link=panel.getByRole("link",{name:/Создать заявку с этой площадкой/});
      const href=await link.getAttribute("href");expect(href).toBeTruthy();const destination=new URL(href!,web);expect(destination.pathname).toBe("/events/new");expect(destination.searchParams.get("venue")).toBe(item.venue.id);expect(destination.searchParams.get("hall")).toBe(target);
      await expect(page.locator(".sticky-cta a")).toHaveAttribute("href",href!);
      const calendar=page.locator(".profile-calendar-panel");
      const chosen=receipt.halls.find(h=>h.id===target)!;
      await expect(calendar.getByTestId("venue-calendar-scope")).toContainText(`Выбранный зал: ${chosen.name} · до ${chosen.capacity} гостей`);
      for(const row of receipt.slots){
        if(row.hall_id===target)await expect(calendar).toContainText(formatClock(row.starts_at));
        else await expect(calendar).not.toContainText(formatClock(row.starts_at));
      }
      if(item===multi)await expect(page.locator(".profile-facts-strip")).toContainText("Вместимость в профиле площадки");
      await save("public-selected");
      await link.click();await expect(page.locator("#m4")).toBeVisible({timeout:15000});
      const stored=()=>page.evaluate(k=>JSON.parse(localStorage.getItem(k)||"{}").draft?.assemblyV5,KEY);
      await expect.poll(stored).toMatchObject({venue:item.venue.id,hall:"Основной зал",hallId:target});
      await page.getByRole("navigation",{name:"Части события"}).getByRole("button",{name:/Гости/}).click();
      const rail=page.locator("#m4 .m4-car");await rail.focus();
      const selected=rail.locator(".m4-card.is-center .m4-card-t");
      for(let i=0;i<7&&await selected.textContent()!=="80";i++)await page.keyboard.press("ArrowRight");
      await expect(selected).toHaveText("80");await page.keyboard.press("Enter");
      await expect.poll(stored).toMatchObject({venue:item.venue.id,hall:"Основной зал",hallId:target,guests:80});
      await expect(page.locator(".m4-core-warn")).toHaveCount(0);
      await save("constructor");await page.reload();await expect(page.locator("#m4")).toBeVisible();await expect.poll(stored).toMatchObject({venue:item.venue.id,hall:"Основной зал",hallId:target,guests:80});await expect(page.locator(".m4-core-warn")).toHaveCount(0);await save("constructor-reload");
      expect(guestReads).toBeGreaterThanOrEqual(2);expect(writes).toEqual([]);
      if(item===multi&&width===390){
        // The existing default is the first hall. A catalogue date link may
        // refer to the other exact hall; filtering by the default would hide it.
        const defaultHall=receipt.halls[0].id;
        const exactSlot=receipt.slots.find(s=>s.hall_id!==defaultHall)!;
        expect(exactSlot.hall_id).not.toBe(defaultHall);
        await page.goto(`${item.path}?slot=${encodeURIComponent(exactSlot.id)}&date=${encodeURIComponent(moscowDate(exactSlot.starts_at))}`);
        await expect(selector).toHaveValue(exactSlot.hall_id);
        expect(new URL((await link.getAttribute("href"))!,web).searchParams.get("hall")).toBe(exactSlot.hall_id);
        await expect(calendar).toContainText(formatClock(exactSlot.starts_at));await expect(calendar.locator(".slot-day-hit")).toBeVisible();
        for(const row of receipt.slots.filter(s=>s.hall_id===defaultHall))await expect(calendar).not.toContainText(formatClock(row.starts_at));
        await save("actual-slot-link");
        // Older/partial payload with absent hall IDs, based on the real receipt only.
        await context.route(`${API_BASE}${item.path}`,async route=>{
          const actual=await route.fetch();const body=await actual.json() as Venue;
          await route.fulfill({response:actual,json:{...body,slots:body.slots.map(({hall_id:_id,...slot})=>slot)}});
        });
        await page.goto(item.path);await expect(page.locator("main.venue-profile-reference h1")).toContainText(receipt.name);
        await selector.selectOption(target);await expect(calendar).toContainText("Доступность выбранного зала уточняется");
        await expect(calendar.locator(".slot-list")).toHaveCount(0);await expect(calendar).not.toContainText("В календаре пока нет доступных слотов");
        await expect(link).toHaveAttribute("href",href!);await save("injected-legacy-hall-unknown");
        expect(writes).toEqual([]);
      }
    }finally{await context.close();}
  }
  // True empty public availability: the one actual slot is held by a synthetic customer.
  const customer=await register(request,`hall-hold-customer-${suffix}@booker.test`,"Synthetic hold customer");
  const custOrg=await postJson<{id:string}>(request,"/orgs",customer.token,{name:"Synthetic hold customer",kind:"customer"});
  const e=await postJson<{id:string}>(request,"/events",customer.token,{organization_id:custOrg.id,title:"Synthetic hall hold",city:"Москва",event_date:one.slots[0].starts_at,guest_count:80},custOrg.id);
  const r=await postJson<{id:string}>(request,`/events/${e.id}/requests`,customer.token,{resource_type:"venue",resource_id:single.venue.id},custOrg.id);
  const offer=await postJson<{id:string;booking_id:string;version:{quote_id:string}}>(request,`/requests/${r.id}/offers`,single.owner.token,{honorarium_rub:80000,slot_id:single.slots[0].id},single.org.id);
  await postJson(request,`/offers/${offer.id}/ack`,single.owner.token,{side:"supplier",quote_id:offer.version.quote_id},single.org.id);await postJson(request,`/offers/${offer.id}/ack`,customer.token,{side:"customer",quote_id:offer.version.quote_id},custOrg.id);await postJson(request,`/bookings/${offer.booking_id}/hold`,customer.token,{},custOrg.id);
  expect((await guest(single.path)).slots).toEqual([]);
  // Creating a venue always creates a hall. To exercise genuine no-hall recovery,
  // remove only the newly created unpublished fixture hall and its own slot in
  // the strictly isolated SQLite DB. No application write route is altered.
  const db=process.env.BOOKER_DATABASE_URL!.slice("sqlite:///".length);
  execFileSync("python3",["-c",`import sqlite3,sys\np,venue,hall,slot=sys.argv[1:]\nassert p.startswith('/tmp/')\nc=sqlite3.connect(p)\nassert c.execute('SELECT venue_id FROM venue_halls WHERE id=?',(hall,)).fetchone()==(venue,)\nassert c.execute('SELECT resource_id FROM availability_slots WHERE id=?',(slot,)).fetchone()==(hall,)\nc.execute('DELETE FROM availability_slots WHERE id=?',(slot,))\nc.execute('DELETE FROM venue_halls WHERE id=?',(hall,))\nc.commit()`,db,draft.venue.id,draft.venue.hall_id,draft.slots[0].id]);
  const noHall=await getJson<Venue>(request,draft.path,draft.owner.token,draft.org.id);expect(noHall.halls).toEqual([]);expect(noHall.publication_reason_codes).toContain("halls");expect((await request.get(`${API_BASE}${draft.path}`)).status()).toBe(404);
  for(const width of [320,390,1440]){
    const context=await browser.newContext({baseURL,viewport:{width,height:width===1440?900:844},serviceWorkers:"block",reducedMotion:"reduce",proxy:{server:"http://127.0.0.1:9",bypass:"127.0.0.1"}});
    try{
      const writes:string[]=[];await context.route(/^https?:\/\//,route=>{const req=route.request(),u=new URL(req.url());if(![web.origin,api.origin].includes(u.origin))return route.abort();if(u.origin===api.origin&&!["GET","OPTIONS","HEAD"].includes(req.method())){if(u.pathname!=="/analytics/events")writes.push(`${req.method()} ${u.pathname}`);return route.abort();}return route.continue();});
      const page=await context.newPage();await page.goto(single.path);await expect(page.locator("main.venue-profile-reference h1")).toContainText(one.name);await expect(page.locator(".profile-calendar-panel")).toContainText("В календаре пока нет доступных слотов");await expect(page.locator(".profile-calendar-panel .slot-list")).toHaveCount(0);await page.screenshot({path:info.outputPath(`empty-open-${width}.png`),fullPage:true});
      await page.goto(draft.path);await expect(page.locator("main [role=alert]")).toHaveText("Не найдена");await expect(page.locator("#profile-booking")).toHaveCount(0);await page.screenshot({path:info.outputPath(`no-hall-404-${width}.png`),fullPage:true});expect(writes).toEqual([]);
    }finally{await context.close();}
  }
});
