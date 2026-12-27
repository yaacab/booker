import {expect,test,type Page} from "@playwright/test";
import {API_BASE} from "./helpers";

const orgA="venue-count-org-a",orgB="venue-count-org-b";
const venueA="venue-count-a",venueB="venue-count-b";
const label="Завершённые сделки этой площадки в Букере";
const metric=(page:Page)=>page.getByTestId("venue-completed-profile-booking-count");

async function fixture(page:Page,baseURL:string,role:"owner"|"manager"|"viewer"="owner"){
  let org=orgA,venue=venueA,mode:"ok"|"fail"|"delay"="ok";
  let responseId:string|undefined,responseOrg:string|undefined,value:unknown=undefined;
  let reads=0,writes=0;
  let release!:()=>void;
  const gate=new Promise<void>(resolve=>release=resolve);
  await page.addInitScript(({org})=>{
    localStorage.setItem("booker.token","synthetic-venue-count");
    localStorage.setItem("booker.org",org);
  },{org:orgA});
  await page.emulateMedia({reducedMotion:"reduce"});
  await page.route(u=>["http:","https:"].includes(u.protocol),async route=>{
    const req=route.request(),u=new URL(req.url());
    if(u.origin===new URL(baseURL).origin)return route.continue();
    if(u.origin!==new URL(API_BASE).origin)return route.abort();
    const method=req.method(),path=u.pathname;
    const headers={"access-control-allow-origin":"*","access-control-allow-headers":"authorization,content-type,x-booker-org","access-control-allow-methods":"GET,OPTIONS,POST"};
    if(method==="OPTIONS")return route.fulfill({status:204,headers});
    const reply=(json:unknown,status=200)=>route.fulfill({json,status,headers});
    if(method!=="GET"){
      if(path==="/analytics/events")return reply({ok:true});
      writes++;return route.abort();
    }
    if(path==="/me")return reply({email:"fixture@booker.test",organizations:[{id:org,name:"Демо площадка",kind:"venue",role}],active_organization_id:org});
    if(path.endsWith("/calendar-targets"))return reply({items:[{resource_type:"venue",resource_id:venue,venue_id:venue,label:"Демо площадка"}]});
    if(path.endsWith("/supply-completeness"))return reply({applicable:false,score:0});
    if(path===`/venues/${venue}/halls`)return reply({items:[{id:"hall-demo",name:"Демо зал",capacity:100}]});
    if(path===`/venues/${venue}`){
      reads++;
      const body={id:responseId??venue,organization_id:responseOrg??org,
        tariffs:[{id:"tariff-demo",title:"Демо тариф",honorarium_rub:25000}],
        ...(value===undefined?{}:{facts:{completed_profile_booking_count:value}})};
      const current=mode;
      if(current==="delay")await gate;
      if(current==="fail")return reply({detail:"Синтетическая ошибка"},503);
      try{return await reply(body);}catch{return;}
    }
    return reply({items:[]});
  });
  return {reads:()=>reads,writes:()=>writes,mode:(v:typeof mode)=>mode=v,
    value:(v:unknown)=>value=v,identity:(id?:string,orgId?:string)=>{responseId=id;responseOrg=orgId;},
    switchVenue:()=>{org=orgB;venue=venueB;},release:()=>release()};
}

test("existing venue read gives zero, invalid or absent is unknown, independent retry has no extra GET",async({page,baseURL})=>{
  const f=await fixture(page,baseURL!);
  f.mode("fail");await page.goto("/cabinet/venue/halls");
  const panel=page.getByRole("region",{name:"Залы площадки"});
  await expect(panel.getByText("Не удалось загрузить тарифы",{exact:true})).toBeVisible({timeout:15000});
  await expect(metric(page)).toHaveText(label+": Нет данных");
  expect(f.reads()).toBe(2);
  f.mode("ok");f.value(0);await panel.getByRole("button",{name:"Повторить загрузку тарифов"}).click();
  await expect(metric(page)).toHaveText(label+": 0");
  expect(f.reads()).toBe(3);
  for(const value of [undefined,"0",-1,1.5,true,null,Number.MAX_SAFE_INTEGER+1]){
    f.value(value);await page.reload();await expect(panel.getByText("Демо тариф",{exact:false})).toBeVisible();
    await expect(metric(page)).toHaveText(label+": Нет данных");
  }
  f.value(12);
  for(const [id,org] of [[venueB,orgA],[venueA,orgB]]){
    f.identity(id,org);await page.reload();await expect(panel.getByText("Демо тариф",{exact:false})).toBeVisible();
    await expect(metric(page)).toHaveText(label+": Нет данных");
  }
  f.identity();await page.reload();await expect(metric(page)).toHaveText(label+": 12");
  expect(f.writes()).toBe(0);
});

test("late prior scope and real cross-tab storage change cannot display stale private metric",async({page,baseURL})=>{
  const f=await fixture(page,baseURL!);
  const other=await page.context().newPage();
  try{
    f.mode("delay");f.value(91);await page.goto("/cabinet/venue/halls");
    await expect.poll(f.reads).toBe(2);
    await other.goto(new URL("/design/puzzle-venue.png",baseURL).toString());
    await other.evaluate(org=>localStorage.setItem("booker.org",org),orgB);
    await expect(metric(page)).toHaveText(label+": Нет данных");
    const done=page.waitForResponse(r=>new URL(r.url()).pathname===`/venues/${venueA}`&&r.status()===200);
    f.release();await done;
    await expect(metric(page)).toHaveText(label+": Нет данных");
    f.switchVenue();f.mode("ok");f.value(0);await page.reload();
    await expect(metric(page)).toHaveText(label+": 0");
    await other.evaluate(org=>localStorage.setItem("booker.org",org),orgA);
    await expect(metric(page)).toHaveText(label+": Нет данных");
    expect(f.writes()).toBe(0);
  }finally{await other.close();}
});

for(const [role,width] of [["owner",320],["manager",390],["owner",1440],["viewer",1440]] as const){
  test(`private venue count ${role} and layout at ${width}px`,async({page,baseURL},info)=>{
    const f=await fixture(page,baseURL!,role);f.value(12);
    await page.setViewportSize({width,height:844});await page.goto("/cabinet/venue/halls");
    await expect(page.getByText("Демо тариф",{exact:false})).toBeVisible({timeout:15000});
    if(role==="viewer")await expect(metric(page)).toHaveCount(0);
    else await expect(metric(page)).toHaveText(label+": 12");
    expect(f.reads()).toBe(2);expect(f.writes()).toBe(0);
    expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBe(width);
    await page.screenshot({path:info.outputPath(`venue-count-${width}.jpg`),quality:90,type:"jpeg"});
  });
}
