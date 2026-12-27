import {expect,test,type Page} from "@playwright/test";
import {API_BASE} from "./helpers";

const ids=["demo-1","demo-2","demo-3","demo-4"],date="2027-03-08";
const start="2027-03-08T22:00:00.123456+03:00",end="2027-03-09T01:00:00+03:00";
const url=(type="venue",params:Record<string,string>={})=>"/compare?"+new URLSearchParams({type,ids:ids.join(","),...params});
const guestName="Количество гостей",rowName="Зал на выбранное число гостей";
const unknown="Нет подтверждённых данных";
const guestRow=(page:Page)=>page.getByRole("row").filter({has:page.getByRole("rowheader",{name:rowName,exact:true})});
const dayRow=(page:Page)=>page.getByRole("rowheader",{name:"Доступность на дату",exact:true});
const timeRow=(page:Page)=>page.getByRole("rowheader",{name:"Доступность на время",exact:true});
function utcEcho(value:string){
  const fraction=/\.(\d{1,6})(?:Z|[+-]\d{2}:\d{2})$/.exec(value)?.[1];
  return new Date(value).toISOString().slice(0,19)+(fraction?"."+fraction.padEnd(6,"0"):"")+"Z";
}

async function fixture(page:Page,baseURL:string){
  let mode:"ok"|"503"|"legacy"|"wrong-count"|"string-count"|"wrong-date"|"wrong-time"|"wrong-enum"="ok",delay=false;
  let release!:()=>void;
  const pending=new Promise<void>(resolve=>release=resolve);
  const observed:{guest_count:string|null;date:string|null;starts_at:string|null;ends_at:string|null;type:string|null;ids:string|null}[]=[];
  let writes=0;
  await page.emulateMedia({reducedMotion:"reduce"});
  page.setDefaultTimeout(10000);
  await page.route(u=>["http:","https:"].includes(u.protocol),async route=>{
    const req=route.request(),u=new URL(req.url());
    if(u.origin===new URL(baseURL).origin)return route.continue();
    if(u.origin!==new URL(API_BASE).origin)return route.abort();
    const headers={"access-control-allow-origin":"*","access-control-allow-headers":"content-type,authorization,x-booker-org","access-control-allow-methods":"GET,OPTIONS"};
    if(req.method()==="OPTIONS")return route.fulfill({status:204,headers});
    if(req.method()!=="GET"){writes++;return route.abort();}
    const reply=(json:unknown,status=200)=>route.fulfill({json,status,headers});
    if(u.pathname==="/compare"){
      const get=(key:string)=>u.searchParams.get(key);
      const count=get("guest_count"),date=get("date"),s=get("starts_at"),e=get("ends_at"),type=get("target_type");
      observed.push({guest_count:count,date,starts_at:s,ends_at:e,type,ids:get("ids")});
      const current=mode;
      if(delay && count==="50") await pending;
      if(current==="503")return reply({detail:"Синтетический временный сбой"},503);
      const guest=count!==null && current!=="legacy";
      const availability=s&&e?"availability_on_interval":"availability_on_date";
      const columns=ids.map((id,i)=>({id,name:`Демо ${i+1}`,city:"Москва",category:type==="venue"?"venue":"dj",
        verified:true,capacity:120,honorarium_hint:"от 25 000 ₽",
        // Deliberately advertise any-hall availability even in guest responses.
        // Frontend must never treat it as capacity-compatible.
        ...(date?{[availability]:"published_open"}:{}),
        ...(guest?{guest_fit:current==="wrong-enum"?(date?"recorded_fit":"published_fit"):
          i===(count==="50"?0:1)?(date?"published_fit":"recorded_fit"):"unknown"}:{})}));
      try{return await reply({fields:["city","category","verified","capacity","honorarium_hint"],
        detail_fields:[...(date?[availability]:[]),...(guest?["guest_fit"]:[])],columns,
        ...(guest ? {guest_count:current==="wrong-count"?Number(count)+1:current==="string-count"?count:Number(count)}:{}),
        ...(date?{availability_date:current==="wrong-date"?"2027-03-09":date}:{}),
        ...(s&&e?{availability_starts_at:utcEcho(s),availability_ends_at:current==="wrong-time"?"2027-03-09T02:00:00Z":utcEcho(e)}:{})});}catch{return;}
    }
    if(ids.some(id=>u.pathname===`/venues/${id}`||u.pathname===`/artists/${id}`))return reply({media_url:null});
    return reply({items:[],venues:[]});
  });
  return {observed,writes:()=>writes,mode:(v:typeof mode)=>mode=v,delay:()=>{delay=true;},release:()=>{delay=false;release();}};
}

test("explicit count, stale response guard, retry, history and clearing only count",async({page,baseURL})=>{
  const f=await fixture(page,baseURL!);
  await page.goto(url());await expect(page.getByRole("table")).toBeVisible();
  expect(f.observed.at(-1)?.guest_count).toBeNull();
  await expect(guestRow(page)).toHaveCount(0);
  await page.getByRole("button",{name:"Указать число гостей"}).click();
  const input=page.getByLabel(guestName),apply=page.getByRole("button",{name:"Проверить число гостей"});
  await expect(input).toHaveValue("");
  await input.fill("01");await apply.click();
  await expect(page.getByRole("alert").filter({hasText:"положительное целое число"})).toBeVisible();
  expect(f.observed.at(-1)?.guest_count).toBeNull();
  f.delay();await input.fill("50");await apply.click();await expect.poll(()=>f.observed.at(-1)?.guest_count).toBe("50");
  await expect(guestRow(page)).toHaveCount(0);
  await input.fill("80");await apply.click();
  await expect(guestRow(page).getByRole("cell")).toHaveText([unknown,"В карточке есть зал на 80 гостей",unknown,unknown]);
  f.release();await expect(guestRow(page).getByRole("cell")).toHaveText([unknown,"В карточке есть зал на 80 гостей",unknown,unknown]);
  f.mode("503");await page.reload();await page.getByRole("button",{name:"Повторить загрузку сравнения"}).waitFor();
  await expect(input).toHaveValue("80");
  f.mode("ok");await page.getByRole("button",{name:"Повторить загрузку сравнения"}).click();
  await expect(guestRow(page)).toBeVisible();expect(f.observed.at(-1)?.guest_count).toBe("80");
  await page.goBack();await expect(guestRow(page).getByRole("cell")).toHaveText(["В карточке есть зал на 50 гостей",unknown,unknown,unknown]);
  await page.goForward();await expect(input).toHaveValue("80");
  for(const mode of ["legacy","wrong-count","string-count"] as const){
    f.mode(mode);await page.reload();await expect(page.getByRole("table")).toBeVisible();
    await expect(guestRow(page)).toHaveCount(0);await expect(page.getByText("Не удалось подтвердить соответствие числу гостей",{exact:false})).toBeVisible();
  }
  f.mode("wrong-enum");await page.reload();await expect(guestRow(page).getByRole("cell")).toHaveText([unknown,unknown,unknown,unknown]);
  f.mode("ok");await page.getByRole("button",{name:"Сбросить число гостей"}).click();
  await expect(page).toHaveURL(u=>!u.searchParams.has("guest_count"));await expect(page.getByRole("table")).toBeVisible();
  expect(f.writes()).toBe(0);
});

test("dated and interval guest fit is combined, exact context echoes, independent clear controls",async({page,baseURL})=>{
  const f=await fixture(page,baseURL!);
  await page.goto(url("venue",{date,starts_at:start,ends_at:end,guest_count:"80"}));
  const published="Есть опубликованное окно в зале на 80 гостей";
  await expect(guestRow(page).getByRole("cell")).toHaveText([unknown,published,unknown,unknown]);
  await expect(dayRow(page)).toHaveCount(0);await expect(timeRow(page)).toHaveCount(0);
  for(const mode of ["legacy","wrong-date","wrong-time","wrong-count"] as const){
    f.mode(mode);await page.reload();await expect(page.getByRole("table")).toBeVisible();
    await expect(guestRow(page)).toHaveCount(0);await expect(dayRow(page)).toHaveCount(0);await expect(timeRow(page)).toHaveCount(0);
  }
  f.mode("wrong-enum");await page.reload();await expect(guestRow(page).getByRole("cell")).toHaveText([unknown,unknown,unknown,unknown]);
  f.mode("ok");await page.getByRole("button",{name:"Сбросить число гостей"}).click();
  await expect(page).toHaveURL(u=>!u.searchParams.has("guest_count")&&u.searchParams.get("starts_at")===start&&u.searchParams.get("ends_at")===end);
  await expect(timeRow(page)).toBeVisible();
  await page.getByRole("button",{name:"Указать число гостей"}).click();
  await page.getByLabel(guestName).fill("80");await page.getByRole("button",{name:"Проверить число гостей"}).click();
  await expect(guestRow(page).getByRole("cell")).toHaveText([unknown,published,unknown,unknown]);
  await page.getByRole("button",{name:"Сбросить время"}).click();
  await expect(page).toHaveURL(u=>u.searchParams.get("guest_count")==="80"&&u.searchParams.get("date")===date&&!u.searchParams.has("starts_at"));
  await expect(guestRow(page).getByRole("cell")).toHaveText([unknown,published,unknown,unknown]);
  await expect(dayRow(page)).toHaveCount(0);
  await page.getByRole("button",{name:"Сбросить дату"}).click();
  await expect(page).toHaveURL(u=>u.searchParams.get("guest_count")==="80"&&!u.searchParams.has("date"));
  await expect(guestRow(page).getByRole("cell")).toHaveText([unknown,"В карточке есть зал на 80 гостей",unknown,unknown]);
  expect(f.writes()).toBe(0);
});

test("invalid counts, artist count and malformed independent siblings remain blocked",async({page,baseURL})=>{
  const f=await fixture(page,baseURL!);
  for(const path of ["0","01","-1","1.5","1e2","2147483648"," 2",""].map(guest_count=>url("venue",{guest_count})).concat([
    url("venue",{guest_count:"80"})+"&guest_count=81",url("artist",{guest_count:"80"}),
  ])){
    const before=f.observed.length;await page.goto(path);
    await expect(page.getByRole("alert").filter({hasText:"Число гостей"})).toBeVisible();
    expect(f.observed.length).toBe(before);await expect(page.getByRole("table")).toHaveCount(0);
    expect(new URL(page.url()).search).toBe(new URL(path,baseURL).search);
  }
  await expect(page.getByLabel(guestName)).toHaveCount(0);
  await page.getByRole("button",{name:"Сбросить число гостей"}).click();await expect(page.getByRole("table")).toBeVisible();
  await expect(page.getByRole("button",{name:"Указать число гостей"})).toHaveCount(0);
  const before=f.observed.length;
  await page.goto(url("venue",{date:"bad-date",guest_count:"0"}));
  await page.getByRole("button",{name:"Сбросить дату"}).click();
  await expect(page.getByRole("alert").filter({hasText:"Число гостей"})).toBeVisible();expect(f.observed.length).toBe(before);
  await page.goto(url("venue",{date:"bad-date",guest_count:"80"}));
  await page.getByRole("button",{name:"Сбросить число гостей"}).click();
  await expect(page.getByRole("alert").filter({hasText:"Некорректная дата"})).toBeVisible();expect(f.observed.length).toBe(before);
  await page.goto(url("venue",{guest_count:"bad",date,starts_at:start,ends_at:end}));
  await page.getByLabel(guestName).fill("2147483647");await page.getByRole("button",{name:"Проверить число гостей"}).click();
  await expect(guestRow(page)).toBeVisible();
  expect(f.observed.at(-1)).toEqual({guest_count:"2147483647",date,starts_at:start,ends_at:end,type:"venue",ids:ids.join(",")});
  expect(f.writes()).toBe(0);
});

for(const [width,height] of [[320,720],[390,844],[430,932],[1440,900]]){
  test(`guest comparison remains contained at ${width}px`,async({page,baseURL},info)=>{
    const f=await fixture(page,baseURL!);
    await page.setViewportSize({width,height});await page.goto(url("venue",{date,guest_count:"80"}));
    await expect(guestRow(page).getByRole("cell")).toHaveText([unknown,"Есть опубликованное окно в зале на 80 гостей",unknown,unknown]);
    expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBe(width);
    await page.screenshot({path:info.outputPath(`compare-guests-${width}.jpg`),quality:90,type:"jpeg"});
    const region=page.getByRole("region",{name:"Таблица сравнения кандидатов"});
    if(width<768){
      const before=await guestRow(page).getByRole("rowheader").evaluate(e=>e.getBoundingClientRect().left);
      await region.evaluate(e=>{e.scrollLeft=e.scrollWidth;});
      const after=await guestRow(page).getByRole("rowheader").evaluate(e=>e.getBoundingClientRect().left);
      expect(Math.abs(before-after)).toBeLessThanOrEqual(1);
    }
    await expect(page.locator(".compare-table tfoot a").last()).toHaveAttribute("href","/venues/demo-4");
    expect(f.writes()).toBe(0);
  });
}
