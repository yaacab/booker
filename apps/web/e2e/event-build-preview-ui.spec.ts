import { expect,test,type Page } from "@playwright/test";
import { API_BASE,injectSession,postJson,register } from "./helpers";

const path="/events/new/preview";
const role={slot:"role-1",resource_type:"artist",resource_id:"public-artist",hall_id:null,from_rub:100000};
const response={status:"incomplete",note:"Предварительный подбор.",variants:[{tier:"economy",compatibility:"unknown",known_floor_rub:100000,unknown_cost_count:0,items:[role]}]};
const key="booker.eventStudioMapDraft";
async function fill(page:Page){
 const day=new Date(Date.now()+10*86400000).toISOString().slice(0,10);
 await page.getByLabel("Количество гостей").fill("80");
 await page.getByLabel("Дата начала").fill(day);await page.getByLabel("Время начала (МСК)").fill("17:00");
 await page.getByLabel("Дата окончания").fill(day);
 await expect(page.getByLabel("Время окончания (МСК)")).toHaveValue("");
 await page.getByLabel("Время окончания (МСК)").fill("23:00");
 await page.getByLabel("Бюджет, ₽").fill("250000");
 const role = page.getByRole("combobox",{name:"Роль 1",exact:true});
 await role.scrollIntoViewIfNeeded({timeout:10000});
 await role.selectOption({value:"dj"},{timeout:10000});
 await expect(role).toHaveValue("dj");
 console.log("preview form ready");
}

test("preview UI contract: guest/role checks, exact scope, anonymous names, stale and late responses",async({browser,baseURL},info)=>{
 test.setTimeout(150000);
 const ctx=await browser.newContext({baseURL,viewport:{width:390,height:844},reducedMotion:"reduce",serviceWorkers:"block",proxy:{server:"http://127.0.0.1:9",bypass:"127.0.0.1"}});
 let allowed=false,stale=false,delayed=false,posts=0,unexpected=0,publicReads=0;
 let started!:()=>void,release!:()=>void;
 const startedPromise=new Promise<void>(r=>started=r),released=new Promise<void>(r=>release=r);
 const me=(org:string)=>({active_organization_id:org,organizations:[{id:org,kind:"customer",role:allowed?"owner":"viewer"}]});
 try{
  await ctx.route(url=>url.protocol==="http:"||url.protocol==="https:",async route=>{
   const url=new URL(route.request().url()),method=route.request().method();
   if(url.origin===new URL(baseURL!).origin)return route.continue();
   if(url.origin!==new URL(API_BASE).origin)return route.abort();
   const headers={"access-control-allow-origin":"*","access-control-allow-headers":"content-type,authorization,x-booker-org","access-control-allow-methods":"GET,POST,OPTIONS"};
   if(method==="OPTIONS")return route.fulfill({status:204,headers});
   if(url.pathname==="/me"){
     // SiteChrome may independently call /me with scope, but the preview's own call must omit it.
     return route.fulfill({headers,json:me("org1")});
   }
   if(url.pathname==="/event-build/preview"&&method==="POST"){
     posts++;
     expect(route.request().headers()["authorization"]).toBe("Bearer token1");
     expect(route.request().headers()["x-booker-org"]).toBe("org1");
     expect(route.request().postDataJSON().ends_at).toMatch(/23:00:00\+03:00$/);
     if(delayed){started();await released;try{return await route.fulfill({headers,json:response});}catch{return;}}
     return route.fulfill({headers,json:response});
   }
   if(url.pathname==="/artists/public-artist"){
     publicReads++;expect(route.request().headers()["authorization"]).toBeUndefined();
     expect(route.request().headers()["x-booker-org"]).toBeUndefined();
     return route.fulfill({headers,status:stale?404:200,json:{id:"public-artist",name:"DJ Synthetic",category:"dj",city:"Москва",tariffs:[{honorarium_rub:100000}]}});
   }
   if(method==="POST"&&url.pathname==="/analytics/events")return route.fulfill({status:204,headers});
   if(method!=="GET")unexpected++;
   return route.fulfill({headers,json:{items:[]}});
  });
  const page=await ctx.newPage();
  const meHeaders: string[][]=[];
  page.on("request",req=>{if(new URL(req.url()).pathname==="/me")meHeaders.push([req.headers()["authorization"]??"",req.headers()["x-booker-org"]??""]);});
  await page.goto(path);
  console.log("guest preview loaded");
  await expect(page.getByRole("link",{name:"Войти для подбора"})).toHaveAttribute("href","/login?next=%2Fevents%2Fnew%2Fpreview");
  await page.evaluate(k=>{localStorage.setItem(k,"unchanged-local-draft");localStorage.setItem("booker.token","token1");localStorage.setItem("booker.org","org1");window.dispatchEvent(new Event("storage"));},key);
  await expect(page.getByText("Выберите рабочее пространство заказчика",{exact:false})).toBeVisible();
  expect(posts).toBe(0);
  console.log("viewer denied");
  allowed=true;await page.reload();
  await expect(page.getByRole("button",{name:"Подобрать варианты"})).toBeVisible();
  console.log("owner allowed");
  await fill(page);
  await page.getByRole("button",{name:"Подобрать варианты"}).click({timeout:10000});
  console.log("preview click");
  await expect(page.getByText("DJ Synthetic",{exact:true})).toBeVisible();
  console.log("first result");
  await expect(page.getByText("Подбор неполный",{exact:false})).toBeVisible();
  await expect(page.getByText("Известные тарифы: от 100 000 ₽",{exact:true})).toBeVisible();
  await expect(page.getByText("Премиальный",{exact:true})).toHaveCount(0);
  expect(meHeaders.some(([auth,org])=>auth==="Bearer token1"&&!org)).toBe(true);
  await page.screenshot({path:info.outputPath("390-mocked-preview.png"),fullPage:true});
  await page.setViewportSize({width:1440,height:900});await page.screenshot({path:info.outputPath("1440-mocked-preview.png"),fullPage:true});
  await page.getByRole("button",{name:"Закрепить для следующего подбора"}).click();
  await expect(page.getByText("Закреплено: DJ Synthetic",{exact:false})).toBeVisible();
  await expect(page.getByText("Известные тарифы",{exact:false})).toHaveCount(0);
  await page.getByRole("button",{name:"Снять"}).click();
  stale=true;await page.getByRole("button",{name:"Подобрать варианты"}).click();
  await expect(page.getByText("Часть вариантов изменилась",{exact:false})).toBeVisible();
  await expect(page.getByText("DJ Synthetic",{exact:true})).toHaveCount(0);
  await expect(page.getByText("100 000 ₽",{exact:false})).toHaveCount(0);
  stale=false;delayed=true;await page.getByRole("button",{name:"Подобрать варианты"}).click();await startedPromise;
  const before=publicReads;
  // Simulate cross-tab workspace change while preview POST is outstanding.
  await page.evaluate(()=>{localStorage.setItem("booker.org","org2");window.dispatchEvent(new Event("storage"));});
  await expect(page.getByText("Выберите рабочее пространство заказчика",{exact:false})).toBeVisible();
  release();await page.waitForTimeout(300);
  expect(publicReads).toBe(before);
  await expect(page.getByText("DJ Synthetic",{exact:true})).toHaveCount(0);
  expect(await page.evaluate(k=>localStorage.getItem(k),key)).toBe("unchanged-local-draft");
  expect(posts).toBe(3);expect(unexpected).toBe(0);
 }finally{release();await ctx.close();}
});

test("real isolated API preview and public names; only explicit preview read",async({browser,request,baseURL},info)=>{
 test.setTimeout(150000);
 expect(process.env.BOOKER_RUNTIME_ENV).toBe("test");
 expect(process.env.BOOKER_DATABASE_URL).toMatch(/^sqlite:\/\/\/\/tmp\//);
 const customer=await register(request,`e2e-build-preview-${Date.now()}@booker.test`,"Preview customer");
 const org=await postJson<{id:string}>(request,"/orgs",customer.token,{name:"Preview customer",kind:"customer"});
 const ctx=await browser.newContext({baseURL,viewport:{width:390,height:844},reducedMotion:"reduce",serviceWorkers:"block",proxy:{server:"http://127.0.0.1:9",bypass:"127.0.0.1"}});
 let previews=0,otherWrites=0,publicReads=0;
 try{
  await ctx.route(url=>url.protocol==="http:"||url.protocol==="https:",async route=>{
   const u=new URL(route.request().url()),method=route.request().method();
   if(u.origin===new URL(baseURL!).origin)return route.continue();
   if(u.origin!==new URL(API_BASE).origin)return route.abort();
   if(u.pathname==="/event-build/preview"&&method==="POST"){previews++;return route.continue();}
   if(u.pathname==="/analytics/events"&&method==="POST")return route.fulfill({status:204,headers:{"access-control-allow-origin":new URL(baseURL!).origin}});
   if(!["GET","OPTIONS"].includes(method)){otherWrites++;return route.abort();}
   if(/^\/artists\/.+/.test(u.pathname)&&method==="GET"){publicReads++;expect(route.request().headers()["authorization"]).toBeUndefined();expect(route.request().headers()["x-booker-org"]).toBeUndefined();}
   return route.continue();
  });
  const page=await ctx.newPage();
  await injectSession(page,customer.token,org.id);
  await page.evaluate(k=>localStorage.setItem(k,"preserve-me"),key);
  await page.goto(path);
  await fill(page);
  const completed=page.waitForResponse(r=>new URL(r.url()).pathname==="/event-build/preview"&&r.request().method()==="POST");
  await page.getByRole("button",{name:"Подобрать варианты"}).click();
  const reply=await completed;expect(reply.status()).toBe(200);
  expect(reply.headers()["cache-control"]).toContain("no-store");
  const body=await reply.json();
  expect(body.variants.length).toBeGreaterThan(0);
  await expect(page.getByRole("region",{name:"Варианты подбора"})).toBeVisible();
  await expect(page.getByRole("heading",{name:"Экономный"})).toBeVisible();
  const resultCard=page.locator("article").filter({has:page.getByRole("heading",{name:"Экономный"})});
  if(body.variants[0].known_floor_rub===null)await expect(resultCard).toContainText("Цена по запросу");
  await expect(resultCard).toContainText(`Позиции без цены: ${body.variants[0].unknown_cost_count}`);
  expect(publicReads).toBeGreaterThan(0);
  for(const width of [390,1440]){
   await page.setViewportSize({width,height:900});
   expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBe(width);
   if(width===390){
     await page.evaluate(()=>window.scrollTo(0,600));
     const chrome=await page.locator("header.top").evaluate(el=>({position:getComputedStyle(el).position,bottom:el.getBoundingClientRect().bottom}));
     expect(chrome.position).toBe("relative");expect(chrome.bottom).toBeLessThanOrEqual(0);
   }
   await page.evaluate(()=>window.scrollTo(0,0));
   await page.screenshot({path:info.outputPath(`${width}-real-preview.png`),fullPage:true});
  }
  // Demo DJ has an actual two-hour tariff. Changing only the explicit end time
  // must use server's matching-duration price, never multiply the first hint.
  await page.getByLabel("Время окончания (МСК)").fill("19:00");
  const pricedReply=page.waitForResponse(r=>new URL(r.url()).pathname==="/event-build/preview"&&r.request().method()==="POST");
  await page.getByRole("button",{name:"Подобрать варианты"}).click();
  const priced=await pricedReply;expect(priced.status()).toBe(200);
  const pricedData=await priced.json();
  expect(typeof pricedData.variants[0].known_floor_rub).toBe("number");
  await expect(page.getByRole("heading",{name:"Экономный"})).toBeVisible();
  const known=String(pricedData.variants[0].known_floor_rub).replace(/\B(?=(\d{3})+(?!\d))/g," ");
  await expect(page.getByText(`Известные тарифы: от ${known} ₽`,{exact:true})).toBeVisible();
  for(const width of [390,1440]){
    await page.setViewportSize({width,height:900});await page.evaluate(()=>window.scrollTo(0,0));
    await page.screenshot({path:info.outputPath(`${width}-real-exact-duration-price.png`),fullPage:true});
  }
  expect(await page.evaluate(k=>localStorage.getItem(k),key)).toBe("preserve-me");
  expect(previews).toBe(2);expect(otherWrites).toBe(0);
 }finally{await ctx.close();}
});
