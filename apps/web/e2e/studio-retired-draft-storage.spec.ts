import {expect, test, type BrowserContext, type Page} from "@playwright/test";
import {API_BASE} from "./helpers";

const MAP="booker.eventStudioMapDraft", CLASSIC="booker.eventDraft", SUBMIT="booker.eventStudioSubmitKey";
const ordinaryDay=new Date(Date.now()+7*86400000).toISOString().slice(0,10);
const ordinaryMap={draft:{title:"Свадьба",kind:"Свадьба",city:"Москва",date:ordinaryDay,startsAt:"17:00",endsAt:"23:00",guests:80,
 talentIds:[],requirements:["Звук"],version:5,assemblyV5:{format:"wedding",date:Number(ordinaryDay.slice(-2)),dateISO:ordinaryDay,time:"17:00",city:"Москва",guests:80,
 artists:[],artistsDeferred:true,venue:null,venueDeferred:true,rider:{matches:0,open:1,requirements:["Звук"]},budget:50000}},savedAt:"2026-09-10"};
const oldMap=JSON.stringify({...ordinaryMap,draft:{...ordinaryMap.draft,title:"Концерт",kind:"Концерт",assemblyV5:{...ordinaryMap.draft.assemblyV5,format:"concert"}}});
const ordinaryClassic={draft:{what:"Обычный черновик",city:"Москва",date:"",guests:"80",artist:"dj",roles:["dj"],roleQty:{dj:1},venue:"unknown",tech:"unknown",budget:""},step:0,unknown:{},roofName:"",savedAt:"2026-09-10"};
const oldClassic=JSON.stringify({...ordinaryClassic,draft:{...ordinaryClassic.draft,what:"Старый демонстрационный черновик"}});

async function networkGuard(context:BrowserContext,baseURL:string){
 expect(process.env.BOOKER_RUNTIME_ENV).toBe("test");
 expect(process.env.BOOKER_DATABASE_URL).toMatch(/^sqlite:\/\/\/\/tmp\//);
 expect([new URL(API_BASE).hostname,new URL(baseURL).hostname]).toEqual(["127.0.0.1","127.0.0.1"]);
 let writes=0;
 await context.route(/^https?:/,route=>{
  const u=new URL(route.request().url()), method=route.request().method();
  if(u.origin===new URL(baseURL).origin)return route.continue();
  if(u.origin!==new URL(API_BASE).origin)return route.abort();
  if(method==="POST"&&u.pathname==="/analytics/events")return route.fulfill({status:204,headers:{"access-control-allow-origin":new URL(baseURL).origin}});
  if(!["GET","OPTIONS"].includes(method)){writes++;return route.abort();}
  return route.continue();
 });
 return ()=>writes;
}
async function seed(page:Page,includeOrdinary:boolean,secondary?:"pending"|"result"|"complete"){
 await page.goto("/robots.txt");
 return page.evaluate(({map,classic,submit,ordinaryMap,ordinaryClassic,oldMap,oldClassic,includeOrdinary,secondary})=>{
  sessionStorage.setItem("booker.demo.token","stale-demo-marker");sessionStorage.setItem(map,oldMap);sessionStorage.setItem(classic,oldClassic);
  if(includeOrdinary){localStorage.setItem(map,JSON.stringify(ordinaryMap));localStorage.setItem(classic,JSON.stringify(ordinaryClassic));}
  if(secondary){sessionStorage.setItem(submit,"old-submit-marker");sessionStorage.setItem(`${submit}:${secondary}`,"old-event-marker");}
  const snapshot=(storage:Storage)=>Object.fromEntries(Array.from({length:storage.length},(_,i)=>storage.key(i)!).filter(key=>key===map||key===classic||key===submit||key.startsWith(submit+":")||key.startsWith("booker.demo.")).map(key=>[key,storage.getItem(key)]));
  return {local:snapshot(localStorage),session:snapshot(sessionStorage)};
 },{map:MAP,classic:CLASSIC,submit:SUBMIT,ordinaryMap,ordinaryClassic,oldMap,oldClassic,includeOrdinary,secondary});
}
async function stores(page:Page){
 return page.evaluate(({map,classic,submit})=>{
  const snapshot=(storage:Storage)=>Object.fromEntries(Array.from({length:storage.length},(_,i)=>storage.key(i)!).filter(key=>key===map||key===classic||key===submit||key.startsWith(submit+":")||key.startsWith("booker.demo.")).map(key=>[key,storage.getItem(key)]));
  return {local:snapshot(localStorage),session:snapshot(sessionStorage)};
 },{map:MAP,classic:CLASSIC,submit:SUBMIT});
}
for(const mode of ["no-preference","reduce"] as const){
 test(`M04 ${mode}: ordinary local draft resumes and guest login keeps it; legacy draft untouched`,async({browser,baseURL})=>{
  const context=await browser.newContext({baseURL,viewport:mode==="reduce"?{width:1440,height:900}:{width:390,height:844},reducedMotion:mode,serviceWorkers:"block",proxy:{server:"http://127.0.0.1:9",bypass:"127.0.0.1"}});
  try{
   const writes=await networkGuard(context,baseURL!);const page=await context.newPage();await seed(page,true);
   await page.goto("/events/new#eventDate");
   await expect(page.locator(".m4-core-t")).toHaveText("Свадьба");
   const time=page.getByLabel("Время начала",{exact:true});await expect(time).toHaveValue("17:00");
   await time.selectOption("18:00");
   await expect.poll(async()=>JSON.parse((await stores(page)).local[MAP]||"{}").draft?.startsAt).toBe("18:00");
   await page.reload();await expect(page.locator(".m4-core-t")).toHaveText("Свадьба");await expect(time).toHaveValue("18:00");
   await expect(page.locator(".m4-send")).toBeVisible();await page.locator(".m4-send").click();
   await expect(page).toHaveURL(url=>url.pathname==="/login"&&url.searchParams.get("next")==="/events/new?event_studio_map_v1=1");
   const after=await stores(page);expect(after.session[MAP]).toBe(oldMap);expect(after.session[CLASSIC]).toBe(oldClassic);expect(after.session["booker.demo.token"]).toBeUndefined();
   expect(JSON.parse(after.local[MAP]!).draft.startsAt).toBe("18:00");expect(writes()).toBe(0);
  }finally{await context.close();}
 });
}

test("classic wizard reads, edits and reloads only ordinary local draft; no record does not import old draft",async({browser,baseURL})=>{
 for(const existing of [true,false]){
  const context=await browser.newContext({baseURL,viewport:{width:390,height:844},reducedMotion:"reduce",serviceWorkers:"block",proxy:{server:"http://127.0.0.1:9",bypass:"127.0.0.1"}});
  try{
   const writes=await networkGuard(context,baseURL!);const page=await context.newPage();await seed(page,existing);
   await page.goto("/events/new?event_studio_map_v1=0");
   const what=page.getByPlaceholder("Например, выпускной или презентация");await expect(what).toHaveValue(existing?"Обычный черновик":"");
   await what.fill("Обычная правка");await expect.poll(async()=>JSON.parse((await stores(page)).local[CLASSIC]||"{}").draft?.what).toBe("Обычная правка");
   await page.reload();await expect(what).toHaveValue("Обычная правка");
   const after=await stores(page);expect(after.session[CLASSIC]).toBe(oldClassic);expect(after.session[MAP]).toBe(oldMap);expect(after.session["booker.demo.token"]).toBeUndefined();expect(writes()).toBe(0);
  }finally{await context.close();}
 }
});

test("missing ordinary M04 draft never imports legacy session data",async({browser,baseURL})=>{
 const context=await browser.newContext({baseURL,viewport:{width:390,height:844},reducedMotion:"reduce",serviceWorkers:"block",proxy:{server:"http://127.0.0.1:9",bypass:"127.0.0.1"}});
 try{
  const writes=await networkGuard(context,baseURL!);const page=await context.newPage();await seed(page,false);
  await page.goto("/events/new");await expect(page.locator(".m4-core-t")).toHaveText("Новое событие");
  await expect.poll(async()=>JSON.parse((await stores(page)).local[MAP]||"{}").draft?.title).toBe("");
  expect((await stores(page)).session[MAP]).toBe(oldMap);expect(writes()).toBe(0);
 }finally{await context.close();}
});

for(const [path,suffix,includeOrdinary] of [["/events/new","pending",true],["/events/new?m04=0","result",false],["/events/new?event_studio_map_v1=0","complete",true],["/assemble","result",true]] as const){
 test(`ambiguous ${suffix} at ${path} blocks before any hydrate/save/submit`,async({browser,baseURL})=>{
  const context=await browser.newContext({baseURL,viewport:{width:390,height:844},reducedMotion:"reduce",serviceWorkers:"block",proxy:{server:"http://127.0.0.1:9",bypass:"127.0.0.1"}});
  try{
   const writes=await networkGuard(context,baseURL!);const page=await context.newPage();const before=await seed(page,includeOrdinary,suffix);
   await page.goto(path);await expect(page.getByRole("heading",{name:"Проверьте предыдущую отправку"})).toBeVisible();
   await expect(page.locator("main").getByRole("alert")).toContainText("Проверьте свои события в обычном профиле браузера");
   await expect(page.locator('main a[href^="/events/"]')).toHaveCount(0);
   await expect(page.getByRole("link",{name:"Открыть кабинет"})).toHaveAttribute("href","/cabinet");
   await expect(page.locator("#m4,.wizard")).toHaveCount(0);
   await page.waitForTimeout(1000);expect(await stores(page)).toEqual(before);expect(writes()).toBe(0);
   await page.reload();await expect(page.getByRole("heading",{name:"Проверьте предыдущую отправку"})).toBeVisible();
   expect(await stores(page)).toEqual(before);
  }finally{await context.close();}
 });
}
