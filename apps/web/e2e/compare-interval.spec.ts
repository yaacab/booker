import {expect,test,type Page} from "@playwright/test";
import {API_BASE} from "./helpers";

const ids=["demo-1","demo-2","demo-3","demo-4"];
const date="2027-03-08";
const aStart=date+"T18:00:00+03:00",aEnd=date+"T20:00:00+03:00";
const bStart=date+"T22:00:00+03:00",bEnd="2027-03-09T01:00:00+03:00";
const url=(type="artist",params:Record<string,string>={date})=>"/compare?"+new URLSearchParams({type,ids:ids.join(","),...params});
const startName="Начало (МСК)",endName="Окончание (МСК)",nextName="Дата окончания (если другая)";
const rowName="Доступность на время";
const intervalRow=(page:Page)=>page.getByRole("row").filter({has:page.getByRole("rowheader",{name:rowName,exact:true})});
const dayRow=(page:Page)=>page.getByRole("rowheader",{name:"Доступность на дату",exact:true});
const open="Есть опубликованное окно",unknown="Нет подтверждённых данных";
function utcEcho(value:string) {
  const fraction=/\.(\d{1,6})(?:Z|[+-]\d{2}:\d{2})$/.exec(value)?.[1];
  return new Date(value).toISOString().slice(0,19)+(fraction?"."+fraction.padEnd(6,"0"):"")+"Z";
}

async function fixture(page:Page,baseURL:string,type="artist"){
  let mode:"ok"|"503"|"legacy"|"mismatch"="ok",delay=false;
  let release!:()=>void;
  const pending=new Promise<void>(resolve=>release=resolve);
  const observed:{date:string|null;starts_at:string|null;ends_at:string|null;ids:string|null}[]=[];
  let writes=0;
  await page.emulateMedia({reducedMotion:"reduce"});
  await page.route(u=>["http:","https:"].includes(u.protocol),async route=>{
    const req=route.request(),u=new URL(req.url());
    if(u.origin===new URL(baseURL).origin)return route.continue();
    if(u.origin!==new URL(API_BASE).origin)return route.abort();
    const headers={"access-control-allow-origin":"*","access-control-allow-headers":"content-type,authorization,x-booker-org","access-control-allow-methods":"GET,OPTIONS"};
    if(req.method()==="OPTIONS")return route.fulfill({status:204,headers});
    if(req.method()!=="GET"){writes++;return route.abort();}
    const reply=(json:unknown,status=200)=>route.fulfill({json,status,headers});
    if(u.pathname==="/compare"){
      const date=u.searchParams.get("date"),starts_at=u.searchParams.get("starts_at"),ends_at=u.searchParams.get("ends_at");
      observed.push({date,starts_at,ends_at,ids:u.searchParams.get("ids")});
      const current=mode;
      if(delay && starts_at===aStart)await pending;
      if(current==="503")return reply({detail:"Синтетический временный сбой"},503);
      const interval=starts_at && ends_at && current!=="legacy";
      const key=interval?"availability_on_interval":"availability_on_date";
      const columns=ids.map((id,i)=>({id,name:`Демо ${i+1}`,city:"Москва",category:type==="venue"?"venue":"dj",
        verified:true,capacity:100,honorarium_hint:"от 25 000 ₽",
        ...(date?{[key]:i===(starts_at===aStart?0:1)?"published_open":"unknown"}:{})}));
      try{return await reply({fields:["city","category","verified","capacity","honorarium_hint"],detail_fields:date?[key]:[],
        columns,...(date?{availability_date:date}:{}),
        ...(interval?{availability_starts_at:utcEcho(starts_at!),
          availability_ends_at:utcEcho(current==="mismatch"?aEnd:ends_at!)}:{})});}catch{return;}
    }
    if(ids.some(id=>u.pathname===`/${type}s/${id}`))return reply({media_url:null});
    return reply({items:[],venues:[]});
  });
  return {observed,writes:()=>writes,mode:(v:typeof mode)=>mode=v,delay:()=>{delay=true;},release:()=>{delay=false;release();}};
}

test("explicit Moscow interval, no inferred rollover, latest read retry, history and clear",async({page,baseURL})=>{
  const f=await fixture(page,baseURL!);
  await page.goto(url());
  await expect(dayRow(page)).toBeVisible();
  await page.getByRole("button",{name:"Указать точное время"}).click();
  const start=page.getByLabel(startName),end=page.getByLabel(endName),next=page.getByLabel(nextName);
  await expect(start).toHaveValue("");await expect(end).toHaveValue("");await expect(next).toHaveValue("");
  await start.fill("18:00");await end.fill("20:00");f.delay();
  await page.getByRole("button",{name:"Проверить время"}).click();
  await expect.poll(()=>f.observed.at(-1)?.starts_at).toBe(aStart);
  await expect(intervalRow(page)).toHaveCount(0);
  await start.fill("22:00");await end.fill("01:00");
  await page.getByRole("button",{name:"Проверить время"}).click();
  await expect(page.getByRole("alert").filter({hasText:"Окончание"})).toBeVisible();
  expect(f.observed.at(-1)?.starts_at).toBe(aStart);
  await next.fill("2027-03-09");await page.getByRole("button",{name:"Проверить время"}).click();
  await expect.poll(()=>f.observed.at(-1)).toEqual({date,starts_at:bStart,ends_at:bEnd,ids:ids.join(",")});
  await expect(intervalRow(page).getByRole("cell")).toHaveText([unknown,open,unknown,unknown]);
  await expect(dayRow(page)).toHaveCount(0);
  f.release();
  await expect(intervalRow(page).getByRole("cell")).toHaveText([unknown,open,unknown,unknown]);
  f.mode("503");await page.reload();
  await page.getByRole("button",{name:"Повторить загрузку сравнения"}).waitFor();
  await expect(next).toHaveValue("2027-03-09");
  f.mode("ok");await page.getByRole("button",{name:"Повторить загрузку сравнения"}).click();
  await expect(intervalRow(page).getByRole("cell")).toHaveText([unknown,open,unknown,unknown]);
  expect(f.observed.at(-1)?.ends_at).toBe(bEnd);
  await page.goBack();await expect(intervalRow(page).getByRole("cell")).toHaveText([open,unknown,unknown,unknown]);
  await expect(next).toHaveValue("");
  await page.goForward();await expect(intervalRow(page).getByRole("cell")).toHaveText([unknown,open,unknown,unknown]);
  for(const mode of ["legacy","mismatch"] as const){
    f.mode(mode);await page.reload();await expect(page.getByRole("table")).toBeVisible();
    await expect(page.getByText("Не удалось подтвердить доступность на выбранное время",{exact:false})).toBeVisible();
    await expect(intervalRow(page)).toHaveCount(0);await expect(dayRow(page)).toHaveCount(0);
  }
  f.mode("ok");await page.getByRole("button",{name:"Сбросить время"}).click();
  await expect(page).toHaveURL(u=>u.searchParams.get("date")===date&&!u.searchParams.has("starts_at")&&!u.searchParams.has("ends_at"));
  await expect(dayRow(page)).toBeVisible();await page.getByRole("button",{name:"Указать точное время"}).click();
  await expect(start).toHaveValue("");
  await start.fill("18:00");await end.fill("20:00");await page.getByRole("button",{name:"Проверить время"}).click();
  await expect(intervalRow(page)).toBeVisible();
  await page.getByRole("button",{name:"Сбросить дату"}).click();
  await expect(page).toHaveURL(u=>!["date","starts_at","ends_at"].some(k=>u.searchParams.has(k)));
  await expect(page.getByRole("table")).toBeVisible();
  expect(f.writes()).toBe(0);
});

test("malformed, half, duplicate or inconsistent interval URL does not read until corrected",async({page,baseURL})=>{
  const f=await fixture(page,baseURL!);
  for(const path of [
    url("artist",{date,starts_at:aStart}),url("artist",{date,starts_at:aStart,ends_at:aEnd})+"&starts_at="+encodeURIComponent(bStart),
    url("artist",{date,starts_at:date+"T18:00:00",ends_at:aEnd}),url("artist",{date,starts_at:aEnd,ends_at:aStart}),
    url("artist",{date,starts_at:"2027-03-07T18:00:00+03:00",ends_at:aEnd}),url("artist",{starts_at:aStart,ends_at:aEnd}),
  ]){
    const before=f.observed.length;
    await page.goto(path);
    await expect(page.getByRole("alert").filter({hasText:"Некорректное время в ссылке"})).toBeVisible();
    expect(f.observed.length).toBe(before);
    expect(new URL(page.url()).search).toBe(new URL(path,baseURL).search);
    await expect(page.getByRole("table")).toHaveCount(0);
  }
  await page.getByRole("button",{name:"Сбросить время"}).click();
  await expect(page.getByRole("table")).toBeVisible();
  expect(f.observed.at(-1)?.starts_at).toBeNull();expect(f.writes()).toBe(0);
});

test("microsecond UTC echo and explicit multi-day end preserve external URL, past and duplicate date stay blocked",async({page,baseURL})=>{
  const f=await fixture(page,baseURL!);
  const start="2027-03-08T15:00:00.123456Z",end="2027-03-10T00:12:34.654321+03:00";
  await page.goto(url("artist",{date,starts_at:start,ends_at:end}));
  await expect(intervalRow(page)).toBeVisible();
  await expect(page.getByLabel(startName)).toHaveValue("18:00:00.123456");
  await expect(page.getByLabel(endName)).toHaveValue("00:12:34.654321");
  await expect(page.getByLabel(nextName)).toHaveValue("2027-03-10");
  expect(f.observed.at(-1)).toEqual({date,starts_at:start,ends_at:end,ids:ids.join(",")});
  await expect(page.getByRole("button",{name:"Проверить время"})).toBeDisabled();
  f.mode("mismatch");await page.reload();await expect(page.getByRole("table")).toBeVisible();
  await expect(intervalRow(page)).toHaveCount(0);
  f.mode("ok");
  const before=f.observed.length;
  await page.goto(url("artist",{date:"2000-01-01",starts_at:"2000-01-01T10:00:00+03:00",ends_at:"2000-01-01T12:00:00+03:00"}));
  await expect(page.getByRole("alert").filter({hasText:"Некорректное время"})).toBeVisible();
  expect(f.observed.length).toBe(before);
  await page.goto(url("artist",{date,starts_at:aStart,ends_at:aEnd})+"&date=2027-03-09");
  await expect(page.getByRole("alert").filter({hasText:"Некорректная дата"})).toBeVisible();
  await page.getByRole("button",{name:"Сбросить время"}).click();
  await expect(page).toHaveURL(u=>u.searchParams.getAll("date").length===2&&!u.searchParams.has("starts_at"));
  await expect(page.getByRole("alert").filter({hasText:"Некорректная дата"})).toBeVisible();
  expect(f.observed.length).toBe(before);expect(f.writes()).toBe(0);
});

for(const [width,height] of [[320,720],[390,844],[430,932],[1440,900]]){
  test(`venue interval preserves scroll and profile actions at ${width}px`,async({page,baseURL},info)=>{
    const f=await fixture(page,baseURL!,"venue");
    await page.setViewportSize({width,height});
    await page.goto(url("venue",{date,starts_at:bStart,ends_at:bEnd}));
    await expect(intervalRow(page).getByRole("cell")).toHaveText([unknown,open,unknown,unknown]);
    await expect(page.getByLabel(nextName)).toHaveValue("2027-03-09");
    expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBe(width);
    await page.screenshot({path:info.outputPath(`compare-interval-${width}.jpg`),quality:90,type:"jpeg"});
    const region=page.getByRole("region",{name:"Таблица сравнения кандидатов"});
    if(width<768){
      const before=await intervalRow(page).getByRole("rowheader").evaluate(e=>e.getBoundingClientRect().left);
      await region.evaluate(e=>{e.scrollLeft=e.scrollWidth;});
      const after=await intervalRow(page).getByRole("rowheader").evaluate(e=>e.getBoundingClientRect().left);
      expect(Math.abs(before-after)).toBeLessThanOrEqual(1);
    }
    const last=page.locator(".compare-table tfoot a").last();
    await expect(last).toHaveAttribute("href","/venues/demo-4");
    await last.click({trial:true});expect(f.writes()).toBe(0);
  });
}
