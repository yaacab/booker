import { expect, test, type Page } from "@playwright/test";
import { API_BASE } from "./helpers";

const orgId = "venue-refresh-fixture-org";
const venueId = "venue-refresh-fixture";
const venuePath = `/venues/${venueId}`;

type Resource = "halls" | "tariffs";
async function mockVenue(page: Page, resource: Resource, failFirstMutation: boolean) {
  let halls = [{id:"hall-1",name:"Тестовый зал",capacity:100}];
  let tariffs = [{id:"tariff-1",title:"Тестовый тариф",honorarium_rub:10000}];
  let readFailed = false;
  let reads = 0;
  const mutations: {method:string;path:string;data:Record<string,unknown>}[]=[];
  await page.route("**/*",route=>{
    const url=new URL(route.request().url());
    return ["127.0.0.1","localhost"].includes(url.hostname)||url.protocol==="data:" ? route.continue() :route.abort();
  });
  await page.addInitScript(({orgId})=>{
    localStorage.setItem("booker.token","synthetic-venue-refresh-fixture");
    localStorage.setItem("booker.org",orgId);
  },{orgId});
  await page.route(`${API_BASE}/**`,async route=>{
    const {pathname}=new URL(route.request().url());
    const method=route.request().method();
    const headers={"access-control-allow-origin":"*","access-control-allow-headers":"authorization,content-type,x-booker-org","access-control-allow-methods":"GET,POST,PATCH,DELETE,OPTIONS"};
    if(method==="OPTIONS") return route.fulfill({status:204,headers});
    const reply=(json:unknown,status=200)=>route.fulfill({json,status,headers});
    if(pathname==="/me") return reply({email:"fixture@booker.test",organizations:[{id:orgId,name:"Площадка для теста",kind:"venue",role:"owner"}],active_organization_id:orgId});
    if(pathname.endsWith("/calendar-targets")) return reply({items:[{resource_type:"venue",resource_id:venueId,venue_id:venueId,label:"Площадка для теста"}]});
    if(pathname.endsWith("/supply-completeness")) return reply({applicable:false,score:0});
    if(pathname.startsWith(venuePath)&&method!=="GET") {
      const data=route.request().postDataJSON() as Record<string,unknown>;
      mutations.push({method,path:pathname,data});
      if(failFirstMutation&&mutations.length===1) return reply({detail:"Synthetic mutation failed"},503);
      if(resource==="halls"&&pathname===`${venuePath}/halls/hall-1`&&method==="PATCH") halls=[{id:"hall-1",name:String(data.name),capacity:Number(data.capacity)}];
      else if(resource==="halls"&&pathname===`${venuePath}/halls`&&method==="POST") halls.push({id:"hall-2",name:String(data.name),capacity:Number(data.capacity)});
      else if(resource==="tariffs"&&pathname===`${venuePath}/tariffs/tariff-1`&&method==="PATCH") tariffs=[{id:"tariff-1",title:String(data.title),honorarium_rub:Number(data.honorarium_rub)}];
      else return reply({detail:"Unexpected mutation"},400);
      readFailed=true; return reply({ok:true});
    }
    if(pathname===`${venuePath}/halls`) {
      if(resource==="halls") { reads++; if(readFailed) return reply({detail:"Synthetic read failure"},503); }
      return reply({items:halls});
    }
    if(pathname===venuePath) {
      if(resource==="tariffs") { reads++; if(readFailed) return reply({detail:"Synthetic read failure"},503); }
      return reply({tariffs});
    }
    return reply({items:[]});
  });
  return {recover:()=>{readFailed=false;},mutations,reads:()=>reads};
}

for(const [resource,width] of [["halls",320],["tariffs",390]] as const) {
  test(`${resource} edit failure keeps draft; successful edit plus reload failure is explicit and read-only retry`,async({page},info)=>{
    await page.setViewportSize({width,height:844});
    const mock=await mockVenue(page,resource,true);
    await page.goto("/cabinet/venue/halls");
    const panel=page.getByRole("region",{name:"Залы площадки"});
    const tariffPanel=panel.getByRole("region",{name:"Стоимость аренды"});
    const item=resource==="halls"?panel.locator(".hall-card"):tariffPanel.locator("li");
    await expect(item).toBeVisible({timeout:15000});
    await item.getByRole("button",{name:"Изменить"}).click();
    const draftName=resource==="halls"?"Большой зал":"Вечерний тариф";
    const draftAmount=resource==="halls"?"180":"25000";
    await item.getByRole("textbox",{name:"Название"}).fill(draftName);
    const amount=item.getByRole("spinbutton",{name:resource==="halls"?"Вместимость":"Стоимость, ₽"});
    await amount.fill(draftAmount);
    await item.getByRole("button",{name:"Сохранить"}).click();
    await expect.poll(()=>mock.mutations.length).toBe(1);
    await expect(item.getByRole("button",{name:"Сохранить"})).toBeEnabled();
    await expect(item.getByRole("textbox",{name:"Название"})).toHaveValue(draftName);
    await expect(amount).toHaveValue(draftAmount);
    await item.getByRole("button",{name:"Сохранить"}).click();
    const retryText=resource==="halls"?"Повторить загрузку залов":"Повторить загрузку тарифов";
    const warning=resource==="halls"?"Изменения залов сохранены, но список не обновился.":"Изменения тарифов сохранены, но список не обновился.";
    await expect(panel.getByRole("button",{name:retryText})).toBeVisible();
    await expect(panel.getByText(resource==="halls"?"Тестовый зал":"Тестовый тариф",{exact:true})).toHaveCount(0);
    const addForm=resource==="halls"?panel.locator("form").filter({has:page.getByRole("button",{name:"Добавить зал"})}):tariffPanel.locator("form").filter({has:page.getByRole("button",{name:"Добавить тариф"})});
    await page.screenshot({path:info.outputPath("reload-error.png")});
    await expect.soft(panel.getByText(warning,{exact:true})).toBeVisible({timeout:1000});
    for(const field of await addForm.locator("input").all()) await expect.soft(field).toBeDisabled({timeout:1000});
    await expect(addForm.getByRole("button",{name:resource==="halls"?"Добавить зал":"Добавить тариф"})).toBeDisabled();
    expect(mock.mutations).toHaveLength(2);
    const reads=mock.reads(); mock.recover();
    await panel.getByRole("button",{name:retryText}).click();
    await expect(panel.getByText(draftName,{exact:resource==="halls"})).toBeVisible();
    await expect(panel.getByText(warning,{exact:true})).toHaveCount(0);
    expect(mock.reads()).toBeGreaterThan(reads);
    expect(mock.mutations).toHaveLength(2);
    expect(mock.mutations[0]).toEqual(mock.mutations[1]);
    await page.screenshot({path:info.outputPath("recovered.png")});
    expect(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth)).toBe(false);
  });
}

test("successful new hall is not submitted again when reload fails",async({page},info)=>{
  await page.setViewportSize({width:1440,height:900});
  const mock=await mockVenue(page,"halls",false);
  await page.goto("/cabinet/venue/halls");
  const panel=page.getByRole("region",{name:"Залы площадки"});
  await expect(panel.getByText("Тестовый зал",{exact:true})).toBeVisible({timeout:15000});
  const add=panel.locator("form").filter({has:page.getByRole("button",{name:"Добавить зал"})});
  await add.getByRole("textbox",{name:"Новый зал"}).fill("Второй зал");
  await add.getByRole("spinbutton",{name:"Вместимость"}).fill("160");
  await add.getByRole("button",{name:"Добавить зал"}).click();
  await expect(panel.getByRole("button",{name:"Повторить загрузку залов"})).toBeVisible();
  await expect.soft(panel.getByText("Изменения залов сохранены, но список не обновился.",{exact:true})).toBeVisible({timeout:1000});
  await expect(add.getByRole("textbox",{name:"Новый зал"})).toHaveValue("");
  await expect.soft(add.getByRole("textbox",{name:"Новый зал"})).toBeDisabled({timeout:1000});
  expect(mock.mutations).toHaveLength(1);
  mock.recover();await panel.getByRole("button",{name:"Повторить загрузку залов"}).click();
  await expect(panel.getByText("Второй зал",{exact:true})).toBeVisible();
  await expect(panel.getByText("Тестовый зал",{exact:true})).toBeVisible();
  expect(mock.mutations).toHaveLength(1);
  await page.screenshot({path:info.outputPath("new-hall-recovered.png")});
});
