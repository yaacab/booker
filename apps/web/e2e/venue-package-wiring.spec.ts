import { expect, test, type Page } from "@playwright/test";
import { API_BASE } from "./helpers";

const orgId="venue-package-fixture-org", venueId="venue-package-fixture";
const venuePath=`/venues/${venueId}`;
type Tariff={id:string;title:string;honorarium_rub:number;public_package?:unknown};
type ReadMode="ok"|"503"|"missing"|"wrong-venue";

async function mockVenue(page:Page, initialRole:"owner"|"manager"|"viewer", failFirstPackage=false, failHalls=false) {
  let role=initialRole, profileMode:ReadMode="ok", blockedHalls=failHalls;
  let failWrite=failFirstPackage, failAfterAck=failFirstPackage;
  let tariffs:Tariff[]=[
    {id:"t1",title:"Тариф основной",honorarium_rub:80000,public_package:null},
    {id:"t2",title:"Тариф второй",honorarium_rub:95000,public_package:null},
    {id:"t3",title:"Старый тариф",honorarium_rub:45000},
    {id:"t4",title:"Некорректный тариф",honorarium_rub:50000,public_package:{version:2}},
    {id:"t5",title:"Тариф чужого зала",honorarium_rub:60000,public_package:{version:1,venue:{hall_id:"foreign-hall"}}},
  ];
  const halls=[{id:"hall-a",name:"Одинаковый зал",capacity:80},{id:"hall-b",name:"Одинаковый зал",capacity:120}];
  const writes:{method:string;path:string;body:Record<string,unknown>}[]=[];
  let reads=0;
  await page.emulateMedia({reducedMotion:"reduce"});
  await page.route("**/*",route=>{
    const url=new URL(route.request().url());
    return ["127.0.0.1","localhost"].includes(url.hostname)||url.protocol==="data:"?route.continue():route.abort();
  });
  await page.addInitScript(({orgId})=>{
    localStorage.setItem("booker.token","synthetic-venue-package-fixture");
    localStorage.setItem("booker.org",orgId);
  },{orgId});
  await page.route(`${API_BASE}/**`,async route=>{
    const {pathname}=new URL(route.request().url());const method=route.request().method();
    const headers={"access-control-allow-origin":"*","access-control-allow-headers":"authorization,content-type,x-booker-org","access-control-allow-methods":"GET,POST,PATCH,DELETE,OPTIONS"};
    if(method==="OPTIONS") return route.fulfill({status:204,headers});
    const reply=(json:unknown,status=200)=>route.fulfill({json,status,headers});
    if(pathname==="/me") return reply({email:"fixture@booker.test",organizations:[{id:orgId,name:"Синтетическая площадка",kind:"venue",role}],active_organization_id:orgId});
    if(pathname.endsWith("/calendar-targets")) return reply({items:[{resource_type:"venue",resource_id:venueId,venue_id:venueId,label:"Синтетическая площадка"}]});
    if(pathname.endsWith("/supply-completeness")) return reply({applicable:false,score:0});
    if(pathname===`${venuePath}/halls`&&method==="GET") return blockedHalls?reply({detail:"Synthetic hall read failure"},503):reply({items:halls});
    if(pathname===venuePath&&method==="GET") {
      reads++;
      if(profileMode==="503") return reply({detail:"Synthetic profile read failure"},503);
      const data=tariffs.map(t=>{const copy={...t};if(role==="viewer"||profileMode==="missing"&&t.id==="t1")delete copy.public_package;return copy;});
      return reply({id:profileMode==="wrong-venue"?"foreign-venue":venueId,tariffs:data});
    }
    if(pathname.startsWith(`${venuePath}/tariffs`)&&method!=="GET") {
      const body=route.request().postDataJSON() as Record<string,unknown>; writes.push({method,path:pathname,body});
      if(method==="PATCH") {
        const id=pathname.split("/").pop(); const tariff=tariffs.find(t=>t.id===id);
        if(!tariff) return reply({detail:"missing"},404);
        if("public_package" in body) {
          if(failWrite){failWrite=false;return reply({detail:"Synthetic first save failure"},503);}
          tariff.public_package=body.public_package;
          if(failAfterAck){failAfterAck=false;profileMode="503";}
        } else {
          if(typeof body.title==="string")tariff.title=body.title;
          if(typeof body.honorarium_rub==="number")tariff.honorarium_rub=body.honorarium_rub;
        }
        return reply({id:tariff.id,title:tariff.title,honorarium_rub:tariff.honorarium_rub});
      }
      if(method==="POST") { tariffs.push({id:"new-tariff",title:String(body.title),honorarium_rub:Number(body.honorarium_rub),public_package:null});return reply({id:"new-tariff"}); }
      return reply({detail:"unexpected"},400);
    }
    return reply({items:[]});
  });
  return {writes,reads:()=>reads,setMode:(value:ReadMode)=>{profileMode=value;},setRole:(value:typeof role)=>{role=value;},recoverHalls:()=>{blockedHalls=false;}};
}

function tariffRow(page:Page,title:string) { return page.locator(".venue-tariffs > ul > li").filter({hasText:title}); }
async function openPackage(page:Page,title:string) {
  const row=tariffRow(page,title);await row.getByText("Черновик пакета тарифа",{exact:true}).click();
  const panel=row.getByRole("region",{name:"Черновик пакета"});await expect(panel).toBeVisible();return panel;
}

test("manager saves exact hall draft and retries only a failed acknowledged read",async({page},info)=>{
  test.setTimeout(60_000);
  await page.setViewportSize({width:320,height:844});const mock=await mockVenue(page,"manager",true);
  await page.goto("/cabinet/venue/halls");
  const first=await openPackage(page,"Тариф основной");
  const sibling=await openPackage(page,"Тариф второй");
  await first.getByRole("button",{name:"Изменить параметры пакета"}).click();
  const hall=first.getByRole("combobox",{name:"Зал",exact:true});
  await expect(hall).toHaveValue("");
  await expect(hall.locator("option")).toHaveText(["Не указан","Одинаковый зал (зал 1) · до 80 гостей","Одинаковый зал (зал 2) · до 120 гостей"]);
  await hall.selectOption("hall-b");
  await first.getByLabel("Ограничение гостей").fill("100");
  await expect(first.getByRole("button",{name:"Изменить состав и райдер"})).toBeDisabled();
  await first.getByRole("button",{name:"Сохранить параметры"}).click();
  await expect(first.getByRole("alert").filter({hasText:"Не удалось сохранить параметры пакета"})).toBeVisible();
  await expect(hall).toHaveValue("hall-b");
  await expect(first.getByLabel("Ограничение гостей")).toHaveValue("100");
  await first.getByRole("button",{name:"Сохранить параметры"}).click();
  const retry=first.getByRole("button",{name:"Повторить загрузку черновика"});
  await expect(retry).toBeVisible({timeout:10000});
  await expect(first.getByText(/Сохранено, но актуальные сведения ещё не обновились/)).toBeVisible();
  await expect(sibling.locator("button:enabled")).toHaveCount(0);
  await expect(page.getByRole("button",{name:"Добавить тариф"})).toBeDisabled();
  expect(mock.writes).toHaveLength(2);
  expect(mock.writes[0]).toEqual(mock.writes[1]);
  expect(mock.writes[1]).toEqual({method:"PATCH",path:`${venuePath}/tariffs/t1`,body:{public_package:{version:1,venue:{hall_id:"hall-b",guest_limit:100}}}});
  await page.screenshot({path:info.outputPath("ack-read-failed.png")});
  mock.setMode("missing");let reads=mock.reads();await retry.click();
  await expect.poll(()=>mock.reads()).toBeGreaterThan(reads);
  await expect(retry).toBeVisible();expect(mock.writes).toHaveLength(2);
  mock.setMode("wrong-venue");reads=mock.reads();await retry.click();
  await expect.poll(()=>mock.reads()).toBeGreaterThan(reads);
  await expect(retry).toBeVisible();expect(mock.writes).toHaveLength(2);
  mock.setMode("ok");await retry.click();
  await expect(first.getByRole("button",{name:"Очистить пакет"})).toBeVisible();
  await expect(page.getByRole("button",{name:"Добавить тариф"})).toBeEnabled();
  await first.getByRole("button",{name:"Изменить параметры пакета"}).click();
  await expect(hall).toHaveValue("hall-b");
  await expect(first.getByLabel("Ограничение гостей")).toHaveValue("100");
  await first.getByRole("button",{name:"Отмена"}).click();
  await first.getByRole("button",{name:"Изменить состав и райдер"}).click();
  await expect(first.getByRole("button",{name:"Изменить параметры пакета"})).toBeDisabled();
  const items=first.getByRole("group",{name:"Состав пакета",exact:true});
  await items.getByRole("button",{name:"Добавить позицию"}).click();
  await items.getByRole("combobox",{name:"Категория"}).selectOption("sound");
  await items.getByRole("textbox",{name:"Название",exact:true}).fill("Синтетический звук");
  await items.getByRole("combobox",{name:"Условие предоставления"}).selectOption("included");
  await first.getByRole("button",{name:"Сохранить черновик"}).click();
  await expect(first.getByText("Состав пакета: позиций указано: 1",{exact:true})).toBeVisible();
  expect(mock.writes[2]).toEqual({method:"PATCH",path:`${venuePath}/tariffs/t1`,body:{public_package:{version:1,venue:{hall_id:"hall-b",guest_limit:100},items:[{category:"sound",label:"Синтетический звук",fulfilment:"included"}]}}});
  await page.screenshot({path:info.outputPath("package-lists-saved.png")});
  await first.getByRole("button",{name:"Очистить пакет"}).click();
  await first.getByRole("button",{name:"Подтвердить очистку"}).click();
  await expect(first.getByRole("button",{name:"Изменить параметры пакета"})).toBeVisible();
  await expect(first.getByRole("button",{name:"Очистить пакет"})).toHaveCount(0);
  expect(mock.writes[3]).toEqual({method:"PATCH",path:`${venuePath}/tariffs/t1`,body:{public_package:null}});
  expect(mock.writes).toHaveLength(4);
  await expect(tariffRow(page,"Тариф основной").getByText(/80 000 ₽/)).toBeVisible();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth)).toBe(false);
  await page.screenshot({path:info.outputPath("confirmed-clear.png")});
});

test("unknown package and hall reads are not defaulted; legacy tariff writes omit package",async({page},info)=>{
  await page.setViewportSize({width:390,height:844});const mock=await mockVenue(page,"owner",false,true);
  await page.goto("/cabinet/venue/halls");
  const old=await openPackage(page,"Старый тариф");
  await expect(old.getByText(/Сведения о пакете не загружены/)).toBeVisible();
  await expect(old.getByRole("button",{name:"Изменить параметры пакета"})).toHaveCount(0);
  const invalid=await openPackage(page,"Некорректный тариф");
  await expect(invalid.getByText(/Не удалось прочитать сохранённый пакет/)).toBeVisible();
  const foreign=await openPackage(page,"Тариф чужого зала");
  await expect(foreign.getByText(/Сохранённые параметры или связанный зал не подтверждены/)).toBeVisible();
  const first=await openPackage(page,"Тариф основной");
  await first.getByRole("button",{name:"Изменить параметры пакета"}).click();
  await expect(first.getByRole("combobox",{name:"Зал",exact:true})).toBeDisabled();
  await expect(first.getByText("Список залов не загружен.")).toBeVisible();
  await first.getByRole("button",{name:"Отмена"}).click();
  mock.recoverHalls();await page.getByRole("button",{name:"Повторить загрузку залов"}).click();
  await expect(foreign.getByRole("button",{name:"Изменить параметры пакета"})).toHaveCount(0);
  await first.getByRole("button",{name:"Изменить параметры пакета"}).click();
  await expect(first.getByRole("combobox",{name:"Зал",exact:true})).toBeEnabled();
  await first.getByRole("button",{name:"Отмена"}).click();
  const row=page.locator(".venue-tariffs > ul > li").first();
  await row.getByRole("button",{name:"Изменить",exact:true}).click();
  await row.getByLabel("Название",{exact:true}).fill("Тариф переименован");
  await row.getByLabel("Стоимость, ₽",{exact:true}).fill("81000");
  await row.getByRole("button",{name:"Сохранить",exact:true}).click();
  await expect(tariffRow(page,"Тариф переименован").getByText(/81 000 ₽/)).toBeVisible();
  const add=page.locator(".venue-tariffs form").filter({has:page.getByRole("button",{name:"Добавить тариф"})});
  await add.getByLabel("Тариф",{exact:true}).fill("Новый тариф");
  await add.getByLabel("Стоимость, ₽",{exact:true}).fill("42000");
  await add.getByRole("button",{name:"Добавить тариф"}).click();
  await expect(tariffRow(page,"Новый тариф").getByText(/42 000 ₽/)).toBeVisible();
  expect(mock.writes).toEqual([
    {method:"PATCH",path:`${venuePath}/tariffs/t1`,body:{title:"Тариф переименован",honorarium_rub:81000}},
    {method:"POST",path:`${venuePath}/tariffs`,body:{title:"Новый тариф",honorarium_rub:42000}},
  ]);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth)).toBe(false);
  await page.screenshot({path:info.outputPath("legacy-price-preserved.png")});
});

test("stale active organization cannot write and viewer has no package editor",async({page})=>{
  await page.setViewportSize({width:1440,height:900});const mock=await mockVenue(page,"manager");
  await page.goto("/cabinet/venue/halls");
  const first=await openPackage(page,"Тариф основной");
  await first.getByRole("button",{name:"Изменить параметры пакета"}).click();
  await first.getByLabel("Длительность, мин").fill("120");
  await page.evaluate(()=>localStorage.setItem("booker.org","different-synthetic-workspace"));
  await first.getByRole("button",{name:"Сохранить параметры"}).click();
  await expect(first.getByRole("alert").filter({hasText:"Не удалось сохранить параметры пакета"})).toBeVisible();
  expect(mock.writes).toHaveLength(0);
  mock.setRole("viewer");await page.reload();
  await expect(page.getByText(/Тариф основной · 80 000 ₽/)).toBeVisible();
  await expect(page.getByText("Черновик пакета тарифа",{exact:true})).toHaveCount(0);
  await expect(page.getByRole("button",{name:"Добавить тариф"})).toHaveCount(0);
  expect(mock.writes).toHaveLength(0);
});
