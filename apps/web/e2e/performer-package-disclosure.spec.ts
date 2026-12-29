import {expect,test} from "@playwright/test";
import {API_BASE} from "./helpers";

test("artist owner private disclosure is explicit, fresh and exact; no replay or eager reads",async({browser,baseURL},info)=>{
  test.setTimeout(90_000);
  expect(new URL(baseURL!).hostname).toBe("127.0.0.1");
  expect(new URL(API_BASE).hostname).toBe("127.0.0.1");
  const org={id:"disclosure-fixture-org",name:"Демо",kind:"artist",role:"owner"};
  const a="artist-disclosure-a",b="artist-disclosure-b";
  const artists=[{resource_type:"artist",resource_id:a,label:"Артист A"},{resource_type:"artist",resource_id:b,label:"Артист B"}];
  type Tariff={id:string;title:string;honorarium_rub:number;public_package:unknown;enabled:boolean;revision:number};
  const rows:Record<string,Tariff[]>={[a]:[{id:"target",title:"Тариф A",honorarium_rub:30000,public_package:{version:1,artist:{sets:1}},enabled:false,revision:1},
    {id:"other",title:"Другой тариф A",honorarium_rub:20000,public_package:null,enabled:false,revision:1}],
    [b]:[{id:"target-b",title:"Тариф B",honorarium_rub:40000,public_package:{version:1,artist:{sets:7}},enabled:false,revision:1}]};
  const digest=(n:number)=>n.toString(16).padStart(64,"0");
  const revision=(n:number)=>`00000000-0000-4000-8000-${String(n).padStart(12,"0")}`;
  const preview=(t:Tariff)=>({enabled:t.enabled,preview:t.public_package==null?null:{id:t.id,title:t.title,honorarium_rub:t.honorarium_rub,public_package:t.public_package},preview_digest:t.public_package==null?null:digest(t.revision),revision:revision(t.revision)});
  const calls:{method:string;path:string;body?:unknown}[]=[];
  const profileReads:string[]=[];
  let consentAttempts=0,failRead=false,delayA=false,unexpectedWrites=0;
  let release!:()=>void;const gate=new Promise<void>(r=>{release=r});
  const context=await browser.newContext({baseURL,viewport:{width:390,height:844},serviceWorkers:"block",proxy:{server:"http://127.0.0.1:9",bypass:"127.0.0.1"}});
  try{
    await context.addInitScript(id=>{localStorage.setItem("booker.token","synthetic-session-only");localStorage.setItem("booker.org",id);},org.id);
    await context.route(u=>u.protocol==="http:"||u.protocol==="https:",async route=>{
      const u=new URL(route.request().url());
      if(u.origin===new URL(baseURL!).origin)return route.continue();
      if(u.origin!==new URL(API_BASE).origin)return route.abort();
      const headers={"access-control-allow-origin":new URL(baseURL!).origin,"access-control-allow-headers":"content-type,authorization,x-booker-org","access-control-allow-methods":"GET,POST,PATCH,PUT,OPTIONS"};
      const reply=(json:unknown,status=200)=>route.fulfill({status,headers,json});
      const method=route.request().method();
      if(method==="OPTIONS")return route.fulfill({status:204,headers});
      const match=u.pathname.match(/^\/artists\/([^/]+)\/tariffs\/([^/]+)(\/package-disclosure)?$/);
      const tariff=match?rows[match[1]]?.find(t=>t.id===match[2]):undefined;
      if(match && tariff && match[3]){
        calls.push({method,path:u.pathname,...(method==="PUT"?{body:route.request().postDataJSON()}: {})});
        if(!["owner","admin"].includes(org.role))return reply({detail:"denied"},403);
        if(method==="GET"){
          if(match[1]===a && failRead){failRead=false;return reply({detail:"synthetic refresh failure"},503);}
          if(match[1]===a && delayA)await gate;
          return reply(preview(tariff));
        }
        if(method==="PUT"){
          const body=route.request().postDataJSON() as {enabled:boolean;expected_preview_digest?:string;expected_revision?:string};
          consentAttempts++;
          if(body.enabled && (body.expected_preview_digest!==digest(tariff.revision)||body.expected_revision!==revision(tariff.revision)))return reply({detail:"stale"},409);
          if(consentAttempts===1){tariff.revision++;return reply({detail:"synthetic conflict"},409);}
          tariff.enabled=body.enabled;tariff.revision++;
          if(consentAttempts===2)failRead=true;
          return reply({enabled:body.enabled});
        }
      }
      if(match && tariff && !match[3] && method==="PATCH"){
        const body=route.request().postDataJSON() as Record<string,unknown>;calls.push({method,path:u.pathname,body});
        if("title" in body)tariff.title=String(body.title);
        if("honorarium_rub" in body)tariff.honorarium_rub=Number(body.honorarium_rub);
        if("public_package" in body)tariff.public_package=body.public_package;
        tariff.enabled=false;tariff.revision++;
        return reply({id:tariff.id,title:tariff.title,honorarium_rub:tariff.honorarium_rub});
      }
      if(method==="PATCH" && u.pathname===`/artists/${a}`){
        calls.push({method,path:u.pathname,body:route.request().postDataJSON()});
        return reply({id:a});
      }
      if(method!=="GET"){
        if(u.pathname==="/analytics/events")return reply({});
        unexpectedWrites++;return route.abort();
      }
      if(u.pathname==="/me")return reply({email:"demo@booker.test",organizations:[org],active_organization_id:org.id});
      if(u.pathname.endsWith("/calendar-targets"))return reply({items:artists});
      if(u.pathname.endsWith("/supply-completeness"))return reply({score:80,publication_enabled:false,missing:[]});
      const artist=artists.find(x=>u.pathname===`/artists/${x.resource_id}`);
      if(artist){profileReads.push(artist.resource_id);return reply({id:artist.resource_id,name:artist.label,city:"Москва",category:"dj",verified:true,media_url:null,rider:{},slots:[],tariffs:rows[artist.resource_id].map(({id,title,honorarium_rub,public_package})=>({id,title,honorarium_rub,public_package}))});}
      return reply({items:[]});
    });
    const page=await context.newPage();const errors:string[]=[];page.on("pageerror",e=>errors.push(e.message));
    await page.goto("/cabinet/performer/services");
    const widget=page.locator("section.dashboard-widget",{has:page.getByRole("heading",{name:"Витрина и райдер"})});
    const profile=widget.getByTestId("performer-portfolio-summary");
    await expect(profile).toContainText("Артист A");
    const section=widget.getByTestId("performer-tariff-disclosure-target");
    await expect.soft(section).toHaveCount(1,{timeout:1200});
    await expect.soft(widget.getByTestId("performer-tariff-disclosure-other")).toHaveCount(1,{timeout:1200});
    expect(calls).toHaveLength(0);
    if(!await section.count())return;
    const checkbox=section.getByRole("checkbox");
    const enable=section.getByRole("button",{name:"Подтвердить согласие на будущий показ"});
    const retry=section.getByRole("button",{name:"Повторить загрузку предпросмотра"});
    const getReads=()=>calls.filter(c=>c.method==="GET").length;
    const puts=()=>calls.filter(c=>c.method==="PUT");
    await section.locator("summary").click();
    await expect(checkbox).not.toBeChecked();await expect(enable).toBeDisabled();
    expect(calls).toEqual([{method:"GET",path:`/artists/${a}/tariffs/target/package-disclosure`}]);
    await checkbox.check();

    // Legacy price edit invalidates the preview; it never includes consent/package fields.
    const price=widget.locator("ul.dashboard-list > li").first();
    await price.getByRole("button",{name:"Изменить",exact:true}).click();
    await price.getByLabel("Гонорар, ₽").fill("31000");
    await price.getByRole("button",{name:"Сохранить",exact:true}).click();
    await expect.poll(()=>calls.filter(c=>c.method==="PATCH").length).toBe(1);
    await expect(profile).toContainText("Артист A");
    expect(calls.find(c=>c.method==="PATCH")?.body).toEqual({title:"Тариф A",honorarium_rub:31000});
    expect(puts()).toHaveLength(0);
    await section.locator("summary").click();
    await expect(checkbox).not.toBeChecked();await expect(enable).toBeDisabled();
    await expect(section.getByText("31 000 ₽",{exact:true})).toBeVisible();
    await checkbox.check();

    // Package editing preserves title/price, invalidates consent preview even while open.
    const packagePanel=widget.getByTestId("performer-tariff-package-target");
    await packagePanel.locator("summary").click();
    await packagePanel.getByRole("button",{name:"Изменить параметры пакета"}).click();
    await packagePanel.getByLabel("Количество сетов").fill("2");
    await packagePanel.getByRole("button",{name:"Сохранить параметры"}).click();
    await expect(packagePanel.getByRole("button",{name:"Изменить параметры пакета"})).toBeEnabled();
    expect(calls.filter(c=>c.method==="PATCH")[1].body).toEqual({public_package:{version:1,artist:{sets:2}}});
    await expect(enable).toHaveCount(0);
    await expect(retry).toBeVisible();expect(puts()).toHaveLength(0);
    // Represent a third-party tariff update while the local profile is unchanged.
    rows[a][0].public_package={version:1,artist:{sets:3}}; rows[a][0].revision++;
    const profileBefore=profileReads.length;
    await retry.click();await expect(checkbox).not.toBeChecked();await expect(enable).toBeDisabled();
    expect(profileReads.slice(profileBefore)).toEqual([a]);

    for(const width of [320,390,1440]){
      await page.setViewportSize({width,height:width===320?568:844});
      const m=await section.evaluate(el=>({page:document.documentElement.scrollWidth,view:document.documentElement.clientWidth,widget:el.clientWidth,scroll:el.scrollWidth}));
      console.log(JSON.stringify({width,...m}));expect(m.page).toBeLessThanOrEqual(m.view+1);expect(m.scroll).toBeLessThanOrEqual(m.widget+1);
      if(width===390){await checkbox.scrollIntoViewIfNeeded();await page.screenshot({path:info.outputPath("consent-390.png")});}
    }

    await checkbox.check();
    await enable.evaluate(el=>{(el as HTMLButtonElement).click();(el as HTMLButtonElement).click();});
    await expect(section.getByRole("alert")).toContainText("Предпросмотр изменился");
    expect(puts()).toHaveLength(1);
    expect(puts()[0].body).toEqual({enabled:true,expected_preview_digest:digest(4),expected_revision:revision(4)});
    await retry.click();await expect(checkbox).not.toBeChecked();await expect(enable).toBeDisabled();
    await checkbox.check();await enable.click();
    await expect(section.getByRole("alert")).toContainText("Согласие сохранено, но");
    expect(puts()).toHaveLength(2);
    expect(puts()[1].body).toEqual({enabled:true,expected_preview_digest:digest(5),expected_revision:revision(5)});
    const before=getReads();await retry.click();
    await expect(section.getByText("Согласие на будущий показ сохранено.",{exact:true})).toBeVisible();
    expect(getReads()-before).toBe(1);expect(puts()).toHaveLength(2);
    const revoke=section.getByRole("button",{name:"Отозвать согласие",exact:true});
    await revoke.click();await section.getByRole("button",{name:"Отмена"}).click();expect(puts()).toHaveLength(2);
    await revoke.click();await section.getByRole("button",{name:"Подтвердить отзыв согласия"}).click();
    await expect(checkbox).not.toBeChecked();expect(puts()[2].body).toEqual({enabled:false});
    expect(puts()).toHaveLength(3);

    // Legacy rider edit invalidates the local preview without changing consent data.
    await checkbox.check();
    await widget.getByRole("button",{name:"Заполнить",exact:true}).click();
    const rider=widget.getByTestId("performer-rider-form");
    await rider.getByLabel("Формат").fill("Live");
    await rider.getByRole("button",{name:"Сохранить райдер"}).click();
    await expect.poll(()=>calls.filter(c=>c.method==="PATCH"&&c.path===`/artists/${a}`).length).toBe(1);
    await expect(profile).toContainText("Артист A");
    expect(calls.find(c=>c.method==="PATCH"&&c.path===`/artists/${a}`)?.body).toEqual({rider_json:JSON.stringify({format:"Live"})});
    expect(puts()).toHaveLength(3);
    // Delay an explicit open GET, switch profile, then accept only the new profile preview.
    delayA=true;
    const late=page.waitForRequest(r=>new URL(r.url()).pathname===`/artists/${a}/tariffs/target/package-disclosure`&&r.method()==="GET");
    await section.locator("summary").click();await late;
    await widget.getByTestId("performer-artist-selector").locator("select").selectOption(b);
    await expect(profile).toContainText("Артист B");
    const next=widget.getByTestId("performer-tariff-disclosure-target-b");
    await next.locator("summary").click();
    await expect(next.getByRole("heading",{name:"Тариф B"})).toBeVisible();
    release();await page.waitForTimeout(350);
    await expect(next.getByRole("heading",{name:"Тариф B"})).toBeVisible();
    await expect(next.getByRole("checkbox")).not.toBeChecked();
    expect(puts()).toHaveLength(3);

    for(const role of ["admin","manager","viewer"]){
      org.role=role;const prev=getReads();
      await page.reload();await expect(profile).toContainText("Артист B");
      if(role==="admin"){await expect(next).toHaveCount(1);expect(getReads()).toBe(prev);await next.locator("summary").click();await expect(next.getByRole("checkbox")).not.toBeChecked();expect(getReads()-prev).toBe(1);}
      else{await expect(next).toHaveCount(0);expect(getReads()).toBe(prev);}
    }
    expect(puts()).toHaveLength(3);expect(unexpectedWrites).toBe(0);expect(errors).toEqual([]);
    console.log(JSON.stringify({calls,profileReads,unexpectedWrites,errors}));
  }finally{release();await context.close();}
});
