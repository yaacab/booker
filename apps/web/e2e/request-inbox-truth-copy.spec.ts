import { expect, test } from "@playwright/test";
import { API_BASE, injectSession, seedCrossRoleEvent } from "./helpers";

test("addressed request distinguishes unavailable facts from explicit empty values without expanding API data", async ({ page, request, baseURL }, info) => {
  test.setTimeout(90_000);
  const api=new URL(API_BASE),web=new URL(baseURL!);
  const isolated=(url:URL,port:string)=>url.protocol==="http:"&&url.hostname==="127.0.0.1"&&!!url.port&&url.port!==port;
  if(process.env.BOOKER_RUNTIME_ENV!=="test"||process.env.BOOKER_ALLOW_DEMO_SEED!=="1"||
    !process.env.BOOKER_DATABASE_URL?.startsWith("sqlite:////tmp/")||
    !process.env.BOOKER_UPLOAD_DIR?.startsWith("/tmp/")||!process.env.BOOKER_E2E_TOKEN_CACHE?.startsWith("/tmp/")||
    process.env.BOOKER_PAYMENT_PROVIDER!=="stub"||process.env.BOOKER_EMAIL_PROVIDER!=="disabled"||
    (process.env.BOOKER_SMS_PROVIDER||"disabled")!=="disabled"||(process.env.BOOKER_PUSH_PROVIDER||"disabled")!=="disabled"||
    !isolated(api,"8000")||!isolated(web,"3000")||api.origin===web.origin||process.env.BOOKER_CORS_ORIGINS!==web.origin)
    throw new Error("Request copy requires isolated loopback test SQLite and disabled delivery");
  const seed=await seedCrossRoleEvent(request);
  const detailRes=await request.get(`${API_BASE}/events/${seed.eventId}`,{headers:{Authorization:`Bearer ${seed.customer.token}`,"X-Booker-Org":seed.customer.orgId}});
  expect(detailRes.ok()).toBe(true);
  const event=await detailRes.json();
  expect(event).toMatchObject({guest_count:80,budget_rub:500000,city:"Москва"});
  const roles=[
    {role:"artist",token:seed.artist.token,org:seed.artist.orgId,id:seed.artistRequestId,path:"/cabinet/performer/requests"},
    {role:"venue",token:seed.venue.token,org:seed.venue.orgId,id:seed.venueRequestId,path:"/cabinet/venue/requests"},
  ];
  let mode:"real"|"full"|"explicit-empty"="real",targetId="";
  const attemptedApiWrites:string[]=[];
  await page.emulateMedia({reducedMotion:"reduce"});
  await page.route(url=>url.protocol==="http:"||url.protocol==="https:",async route=>{
    const req=route.request(),url=new URL(req.url());
    if(url.origin!==api.origin&&url.origin!==web.origin)return route.abort();
    if(!["GET","OPTIONS"].includes(req.method())){
      if(url.origin===api.origin&&url.pathname!=="/analytics/events")attemptedApiWrites.push(`${req.method()} ${url.pathname}`);
      return route.abort();
    }
    if(mode!=="real"&&url.origin===api.origin&&url.pathname==="/requests"&&req.method()==="GET"){
      const response=await route.fetch();
      expect(response.ok()).toBe(true);
      const body=await response.json() as {items:Record<string,unknown>[]};
      expect(body.items.some(item=>item.id===targetId)).toBe(true);
      // These invented values test an optional-response rendering branch only.
      // No API change, no identity/contact or actual private notes are supplied.
      return route.fulfill({response,json:{items:body.items.map(item=>item.id!==targetId?item:{
        ...item,event_city:"Синтетический город",guest_count:42,budget_rub:mode==="full"?150000:null,
        brief:{rider:mode==="full"?["Синтетический свет"]:[],hall:null,wishes:""},
      })}});
    }
    return route.continue();
  });
  const inbox=page.getByTestId("performer-requests-inbox");
  const fact=(label:string)=>inbox.locator(".request-detail-facts > div").filter({has:page.getByText(label,{exact:true})}).locator("dd");
  const budgetLabel="Общий бюджет события (ориентир)";
  for(const role of roles){
    const res=await request.get(`${API_BASE}/requests?organization_id=${role.org}`,{headers:{Authorization:`Bearer ${role.token}`,"X-Booker-Org":role.org}});
    expect(res.ok()).toBe(true);
    const row=(await res.json()).items.find((item:{id:string})=>item.id===role.id);
    expect(row).toBeTruthy();
    for(const key of ["event_city","guest_count","budget_rub","customer_name","brief"])expect(row).not.toHaveProperty(key);
    await injectSession(page,role.token,role.org);
    for(const viewport of [{width:390,height:844},{width:1440,height:900}]){
      await page.setViewportSize(viewport);
      await page.goto(role.path);
      await page.getByRole("list",{name:"Выбор заявки"}).getByRole("button",{name:new RegExp(seed.eventTitle)}).click();
      await expect(inbox.getByRole("heading",{name:seed.eventTitle,exact:true})).toBeVisible();
      await inbox.screenshot({path:info.outputPath(`${role.role}-${viewport.width}-actual-omission.png`)});
      for(const label of ["Заказчик","Город","Гостей",budgetLabel])await expect(fact(label)).toHaveText("Не передано");
      await expect(fact("Райдер")).toHaveText("Сведения о райдере не переданы");
      await expect(inbox.getByRole("button",{name:"Создать предложение"})).toBeVisible();
      await expect(inbox.getByText(/Комиссию платформы и итог для заказчика посчитает сервер/)).toBeVisible();
      expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
    }
  }

  // Mock only the optional fields to verify explicit known values, null, and
  // the existing informational warning, never submit a financial offer.
  const artist=roles[0];
  targetId=artist.id;mode="full";
  await injectSession(page,artist.token,artist.org);
  await page.setViewportSize({width:390,height:844});
  await page.goto(artist.path);
  await page.getByRole("list",{name:"Выбор заявки"}).getByRole("button",{name:new RegExp(seed.eventTitle)}).click();
  await expect(fact("Город")).toHaveText("Синтетический город");
  await expect(fact("Гостей")).toHaveText("42");
  await expect(fact(budgetLabel)).toHaveText("до 150 000 ₽");
  await expect(fact("Райдер")).toHaveText("Синтетический свет");
  const amount=inbox.getByLabel("Сумма вашего предложения, ₽");
  await amount.fill("160000");
  await expect(inbox.getByText(/Выше общего бюджета события/)).toBeVisible();
  await expect(inbox.getByRole("button",{name:"Создать предложение"})).toBeEnabled();
  await amount.fill("140000");
  await expect(inbox.getByText(/Комиссию платформы и итог для заказчика посчитает сервер/)).toBeVisible();
  await inbox.screenshot({path:info.outputPath("mock-full-fields.png")});
  mode="explicit-empty";
  await page.reload();
  await page.getByRole("list",{name:"Выбор заявки"}).getByRole("button",{name:new RegExp(seed.eventTitle)}).click();
  await expect(fact(budgetLabel)).toHaveText("Не указан");
  await expect(fact("Райдер")).toHaveText("Требования не указаны");
  await expect(inbox.getByRole("button",{name:"Создать предложение"})).toBeVisible();
  await inbox.screenshot({path:info.outputPath("mock-explicit-empty.png")});
  expect(attemptedApiWrites).toEqual([]);
});
