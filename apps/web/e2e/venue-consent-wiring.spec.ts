import { expect, test, type Page } from "@playwright/test";
import { API_BASE } from "./helpers";

const orgId="venue-consent-fixture-org", venueId="venue-consent-fixture";
const base=`/venues/${venueId}`, disclosure=`${base}/tariffs/t1/package-disclosure`;
const revision=(n:number)=>`00000000-0000-4000-8000-${String(n).padStart(12,"0")}`;
const digest="a".repeat(64);
const initialPackage={version:1,tariff_unit:"event",venue:{hall_id:"hall-b",guest_limit:100},items:[{category:"sound",label:"Синтетический звук",fulfilment:"included"}]};
type ReadMode="ok"|"503"|"old";

async function mockCabinet(page:Page, initialRole:"owner"|"admin"|"manager"|"viewer", conflictFirst=false, delayFirst=false) {
  let role=initialRole, mode:ReadMode="ok", conflict=conflictFirst, failAfterAck=conflictFirst;
  let enabled=false, rev:string|null=null, revSequence=0, oldRevision:string|null=null;
  let tariff={id:"t1",title:"Основной тариф",honorarium_rub:80000,public_package:initialPackage as unknown};
  let halls=[{id:"hall-a",name:"Одинаковый зал",capacity:80},{id:"hall-b",name:"Одинаковый зал",capacity:120}];
  const sibling={id:"t2",title:"Второй тариф",honorarium_rub:95000,public_package:null};
  const gets:string[]=[];const writes:{method:string;path:string;body:Record<string,unknown>}[]=[];
  let release!:()=>void;const gate=new Promise<void>(resolve=>{release=resolve;});
  function rotate(){rev=revision(++revSequence);}
  function preview(){return {id:tariff.id,title:tariff.title,honorarium_rub:tariff.honorarium_rub,public_package:tariff.public_package};}
  await page.emulateMedia({reducedMotion:"reduce"});
  await page.route("**/*",route=>{const url=new URL(route.request().url());return ["127.0.0.1","localhost"].includes(url.hostname)||url.protocol==="data:"?route.continue():route.abort();});
  await page.addInitScript(({orgId})=>{localStorage.setItem("booker.token","synthetic-venue-consent");localStorage.setItem("booker.org",orgId);},{orgId});
  await page.route(`${API_BASE}/**`,async route=>{
    const {pathname}=new URL(route.request().url()),method=route.request().method();
    const headers={"access-control-allow-origin":"*","access-control-allow-headers":"authorization,content-type,x-booker-org","access-control-allow-methods":"GET,POST,PATCH,PUT,DELETE,OPTIONS"};
    if(method==="OPTIONS")return route.fulfill({status:204,headers});
    const reply=(json:unknown,status=200)=>route.fulfill({json,status,headers});
    if(pathname==="/me")return reply({email:"fixture@booker.test",organizations:[{id:orgId,name:"Синтетическая площадка",kind:"venue",role}],active_organization_id:orgId});
    if(pathname.endsWith("/calendar-targets"))return reply({items:[{resource_type:"venue",resource_id:venueId,venue_id:venueId,label:"Синтетическая площадка"}]});
    if(pathname.endsWith("/supply-completeness"))return reply({applicable:false,score:0});
    if(pathname===base&&method==="GET")return reply({id:venueId,tariffs:[tariff,sibling]});
    if(pathname===`${base}/halls`&&method==="GET")return reply({items:halls});
    if(pathname.endsWith("/package-disclosure")&&method==="GET"){
      gets.push(pathname);
      if(pathname!==disclosure||!["owner","admin"].includes(role))return reply({detail:"forbidden"},403);
      if(delayFirst&&gets.length===1)await gate;
      if(mode==="503")return reply({detail:"Synthetic preview read failure"},503);
      return reply({enabled:mode==="old"?false:enabled,preview:preview(),preview_digest:digest,revision:mode==="old"?oldRevision:rev});
    }
    if(pathname.startsWith(base)&&!["GET","OPTIONS"].includes(method)) {
      const body=route.request().postDataJSON() as Record<string,unknown>;writes.push({method,path:pathname,body});
      if(pathname===disclosure&&method==="PUT") {
        if(!["owner","admin"].includes(role))return reply({detail:"forbidden"},403);
        if(conflict){conflict=false;rotate();return reply({detail:"Synthetic preview revision conflict"},409);}
        if(body.enabled===true&&(body.expected_preview_digest!==digest||body.expected_revision!==rev))return reply({detail:"stale"},409);
        oldRevision=rev;enabled=body.enabled===true;rotate();
        if(failAfterAck){failAfterAck=false;mode="503";}
        return reply({enabled});
      }
      if(pathname===`${base}/tariffs/t1`&&method==="PATCH") {
        if("public_package" in body)tariff={...tariff,public_package:body.public_package};
        else tariff={...tariff,title:String(body.title),honorarium_rub:Number(body.honorarium_rub)};
        enabled=false;rotate();return reply({id:tariff.id,title:tariff.title,honorarium_rub:tariff.honorarium_rub});
      }
      if(pathname===`${base}/halls/hall-b`&&method==="PATCH"){
        halls=halls.map(h=>h.id==="hall-b"?{...h,name:String(body.name),capacity:Number(body.capacity)}:h);
        enabled=false;rotate();return reply({ok:true});
      }
      return reply({detail:"unexpected mutation"},400);
    }
    return reply({items:[]});
  });
  return {gets,writes,setMode:(value:ReadMode)=>{mode=value;},setRole:(value:typeof role)=>{role=value;},release:()=>release()};
}
function firstTariff(page:Page){return page.locator(".venue-tariffs > ul > li").first();}
async function openConsent(page:Page){
  const row=firstTariff(page);await expect(row).toBeVisible({timeout:15000});
  await row.locator("summary").filter({hasText:"Согласие на показ пакета"}).click({timeout:3000});
  return row.getByRole("region",{name:"Согласие на показ пакета",exact:true});
}

test("owner lazy exact preview, revision conflict, acknowledged read recovery and separate revoke",async({page},info)=>{
  test.setTimeout(60_000);await page.setViewportSize({width:320,height:844});
  const mock=await mockCabinet(page,"owner",true);await page.goto("/cabinet/venue/halls");
  await expect(firstTariff(page)).toContainText("Основной тариф");expect(mock.gets).toHaveLength(0);
  const panel=await openConsent(page);
  const preview=panel.getByRole("region",{name:"Точный частный предпросмотр пакета"});
  await expect(preview.getByText("Одинаковый зал (зал 2)",{exact:true})).toBeVisible();
  expect(mock.gets).toEqual([disclosure]);
  const enable=panel.getByRole("button",{name:"Подтвердить согласие на будущий показ"});
  await expect(enable).toBeDisabled();await panel.getByRole("checkbox").check();await enable.click();
  await expect(panel.getByText(/Предпросмотр изменился или недоступен/)).toBeVisible();
  const retry=panel.getByRole("button",{name:"Повторить загрузку предпросмотра"});
  expect(mock.writes).toEqual([{method:"PUT",path:disclosure,body:{enabled:true,expected_preview_digest:digest,expected_revision:null}}]);
  await retry.click();await expect(enable).toBeDisabled();await panel.getByRole("checkbox").check();await enable.click();
  await expect(panel.getByText(/Согласие сохранено, но актуальные сведения ещё не обновились/)).toBeVisible();
  await expect(page.getByRole("button",{name:"Добавить тариф"})).toBeDisabled();
  expect(mock.writes[1]).toEqual({method:"PUT",path:disclosure,body:{enabled:true,expected_preview_digest:digest,expected_revision:revision(1)}});
  expect(mock.writes).toHaveLength(2);
  await panel.screenshot({path:info.outputPath("ack-read-failed.png")});
  const getsBeforeReopen=mock.gets.length;
  const summary=firstTariff(page).locator("summary").filter({hasText:"Согласие на показ пакета"});
  await summary.click();await summary.click();
  await expect(panel.getByText(/Согласие сохранено, но актуальные сведения ещё не обновились/)).toBeVisible();
  expect(mock.gets).toHaveLength(getsBeforeReopen);
  await firstTariff(page).locator("summary").filter({hasText:"Черновик пакета тарифа"}).click();
  await expect(firstTariff(page).getByRole("region",{name:"Черновик пакета"}).getByRole("button",{name:"Изменить параметры пакета"})).toBeDisabled();
  mock.setMode("old");await retry.click();await expect(retry).toBeVisible();expect(mock.writes).toHaveLength(2);
  mock.setMode("ok");await retry.click();
  await expect(panel.getByText("Согласие на будущий показ сохранено.")).toBeVisible();
  await expect(preview.getByText("80 000 ₽",{exact:true})).toBeVisible();
  await panel.getByRole("button",{name:"Отозвать согласие",exact:true}).click();
  expect(mock.writes).toHaveLength(2);
  await panel.getByRole("button",{name:"Подтвердить отзыв согласия"}).click();
  await expect(panel.getByText("Согласие на будущий показ не дано.")).toBeVisible();
  await expect(enable).toBeDisabled();
  expect(mock.writes[2]).toEqual({method:"PUT",path:disclosure,body:{enabled:false}});
  expect(mock.writes).toHaveLength(3);
  expect(mock.gets.every(path=>path===disclosure)).toBe(true);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth)).toBe(false);
  await panel.screenshot({path:info.outputPath("revoke-confirmed.png")});
});

test("admin preview becomes unknown after draft, legacy price and hall changes; no automatic refetch or PUT",async({page},info)=>{
  test.setTimeout(60_000);await page.setViewportSize({width:390,height:844});
  const mock=await mockCabinet(page,"admin");await page.goto("/cabinet/venue/halls");
  let panel=await openConsent(page);await expect(panel.getByRole("checkbox")).toBeVisible();
  await panel.getByRole("checkbox").check(); const before=mock.gets.length;
  await firstTariff(page).locator("summary").filter({hasText:"Черновик пакета тарифа"}).click();
  const packagePanel=firstTariff(page).getByRole("region",{name:"Черновик пакета",exact:true});
  await packagePanel.getByRole("button",{name:"Изменить параметры пакета"}).click();
  await packagePanel.getByLabel("Ограничение гостей").fill("110");
  await packagePanel.getByRole("button",{name:"Сохранить параметры"}).click();
  await expect(packagePanel.getByRole("button",{name:"Изменить параметры пакета"})).toBeVisible();
  await expect(panel.getByRole("checkbox")).toHaveCount(0);expect(mock.gets).toHaveLength(before);
  await panel.getByRole("button",{name:"Повторить загрузку предпросмотра"}).click();
  await expect(panel.getByRole("checkbox")).toBeVisible();await expect(panel.getByRole("checkbox")).not.toBeChecked();
  await panel.getByRole("checkbox").check();
  const beforeHall=mock.gets.length;const secondHall=page.locator(".hall-card").nth(1);
  await secondHall.getByRole("button",{name:"Изменить",exact:true}).click();
  await secondHall.getByLabel("Название",{exact:true}).fill("Новый зал");
  await secondHall.getByRole("button",{name:"Сохранить",exact:true}).click();
  await expect(secondHall.getByText("Новый зал",{exact:true})).toBeVisible();
  await expect(panel.getByRole("checkbox")).toHaveCount(0);expect(mock.gets).toHaveLength(beforeHall);
  await panel.getByRole("button",{name:"Повторить загрузку предпросмотра"}).click();
  await expect(panel.getByText("Новый зал",{exact:true})).toBeVisible();await expect(panel.getByRole("checkbox")).not.toBeChecked();
  const beforePrice=mock.gets.length;
  await firstTariff(page).getByRole("button",{name:"Изменить",exact:true}).click();
  await firstTariff(page).getByLabel("Название",{exact:true}).fill("Новый тариф");
  await firstTariff(page).getByLabel("Стоимость, ₽",{exact:true}).fill("81000");
  await firstTariff(page).getByRole("button",{name:"Сохранить",exact:true}).click();
  await expect(firstTariff(page)).toContainText("Новый тариф");expect(mock.gets).toHaveLength(beforePrice);
  panel=await openConsent(page);
  await expect(panel.getByText("81 000 ₽",{exact:true})).toBeVisible();await expect(panel.getByRole("checkbox")).not.toBeChecked();
  expect(mock.writes.map(w=>w.method)).toEqual(["PATCH","PATCH","PATCH"]);
  expect(mock.writes[0].body).toHaveProperty("public_package");
  expect(mock.writes[2]).toEqual({method:"PATCH",path:`${base}/tariffs/t1`,body:{title:"Новый тариф",honorarium_rub:81000}});
  await panel.screenshot({path:info.outputPath("fresh-preview-after-edits.png")});
});

test("late preview from stale organization is discarded; manager has draft controls but no consent UI",async({page})=>{
  await page.setViewportSize({width:1440,height:900});const mock=await mockCabinet(page,"owner",false,true);
  await page.goto("/cabinet/venue/halls");const panel=await openConsent(page);
  await expect.poll(()=>mock.gets.length).toBe(1);
  await page.evaluate(()=>localStorage.setItem("booker.org","different-synthetic-workspace"));
  const late=page.waitForResponse(response=>response.url().endsWith(disclosure)&&response.status()===200);mock.release();await late;
  await expect(panel.getByRole("region",{name:"Точный частный предпросмотр пакета"})).toHaveCount(0);
  expect(mock.writes).toHaveLength(0);
  mock.setRole("manager");await page.reload();await expect(firstTariff(page)).toContainText("Основной тариф");
  await expect(page.locator("summary").filter({hasText:"Согласие на показ пакета"})).toHaveCount(0);
  await expect(firstTariff(page).locator("summary").filter({hasText:"Черновик пакета тарифа"})).toBeVisible();
  expect(mock.gets).toHaveLength(1);expect(mock.writes).toHaveLength(0);
});
