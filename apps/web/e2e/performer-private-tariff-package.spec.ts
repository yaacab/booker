import { expect, test } from "@playwright/test";
import { API_BASE } from "./helpers";

test("artist private tariff package preserves legacy price, retries acknowledged read, and stays on exact tariff", async ({browser,baseURL},info)=>{
  test.setTimeout(90_000);
  expect(new URL(API_BASE).hostname).toBe("127.0.0.1");
  expect(new URL(baseURL!).hostname).toBe("127.0.0.1");
  const org={id:"artist-package-demo",name:"Демо-организация",kind:"artist",role:"owner"};
  const artists=[{resource_type:"artist",resource_id:"artist-package-a",label:"Артист A"},{resource_type:"artist",resource_id:"artist-package-b",label:"Артист B"}];
  const tariffs: Record<string, {id:string;title:string;honorarium_rub:number;public_package?:unknown}[]> = {
    "artist-package-a":[{id:"legacy",title:"Старый тариф",honorarium_rub:10000},{id:"target",title:"Тариф пакета",honorarium_rub:30000,public_package:null},{id:"invalid",title:"Некорректный пакет",honorarium_rub:20000,public_package:{version:2}}],
    "artist-package-b":[{id:"other",title:"Другой тариф",honorarium_rub:40000,public_package:{version:1,artist:{sets:7}}}],
  };
  const context=await browser.newContext({baseURL,viewport:{width:390,height:844},serviceWorkers:"block",proxy:{server:"http://127.0.0.1:9",bypass:"127.0.0.1"}});
  let releaseRead!:()=>void;
  let readGate=new Promise<void>(resolve=>{releaseRead=resolve});
  const patches:{path:string;body:Record<string,unknown>}[]=[];
  const reads:string[]=[];
  let packageAttempts=0, failRead=false, delayRead=false, unexpectedWrites=0;
  try{
    await context.addInitScript(orgId=>{localStorage.setItem("booker.token","synthetic-session-only");localStorage.setItem("booker.org",orgId);},org.id);
    await context.route(url=>url.protocol==="http:"||url.protocol==="https:",async route=>{
      const url=new URL(route.request().url());
      if(url.origin===new URL(baseURL!).origin)return route.continue();
      if(url.origin!==new URL(API_BASE).origin)return route.abort();
      const headers={"access-control-allow-origin":new URL(baseURL!).origin,"access-control-allow-headers":"content-type,authorization,x-booker-org","access-control-allow-methods":"GET,PATCH,POST,OPTIONS"};
      const reply=(json:unknown,status=200)=>route.fulfill({status,headers,json});
      const method=route.request().method();
      if(method==="OPTIONS")return route.fulfill({status:204,headers});
      if(method==="PATCH" && ["/artists/artist-package-a/tariffs/target","/artists/artist-package-b/tariffs/other"].includes(url.pathname)){
        const body=route.request().postDataJSON() as Record<string,unknown>;
        patches.push({path:url.pathname,body});
        const target=url.pathname.includes("artist-package-b") ? tariffs["artist-package-b"][0] : tariffs["artist-package-a"][1];
        if("public_package" in body){
          packageAttempts++;
          if(packageAttempts===1)return reply({detail:"synthetic write failure"},503);
          target.public_package=body.public_package;
          if(packageAttempts===2 || packageAttempts===6) failRead=true;
        }else{
          if(typeof body.title==="string")target.title=body.title;
          if(typeof body.honorarium_rub==="number")target.honorarium_rub=body.honorarium_rub;
        }
        return reply({id:target.id,title:target.title,honorarium_rub:target.honorarium_rub});
      }
      if(method!=="GET"){
        if(url.pathname==="/analytics/events")return reply({});
        unexpectedWrites++;return route.abort();
      }
      if(url.pathname==="/me")return reply({email:"demo@booker.test",organizations:[org],active_organization_id:org.id});
      if(url.pathname.endsWith("/calendar-targets"))return reply({items:artists});
      if(url.pathname.endsWith("/supply-completeness"))return reply({score:80,publication_enabled:false,missing:[]});
      const artist=artists.find(a=>url.pathname===`/artists/${a.resource_id}`);
      if(artist){
        reads.push(artist.resource_id);
        if(artist===artists[0] && failRead){failRead=false;return reply({detail:"synthetic read failure"},503);}
        if(artist===artists[0] && delayRead)await readGate;
        return reply({id:artist.resource_id,name:artist.label,city:"Москва",category:"dj",verified:true,media_url:null,rider:{},slots:[],tariffs:tariffs[artist.resource_id]});
      }
      return reply({items:[]});
    });
    const page=await context.newPage();
    const errors:string[]=[];page.on("pageerror",e=>errors.push(e.message));
    await page.goto("/cabinet/performer/services");
    const widget=page.locator("section.dashboard-widget",{has:page.getByRole("heading",{name:"Витрина и райдер"})});
    const summary=widget.getByTestId("performer-portfolio-summary");
    await expect(summary).toContainText("Артист A");
    const legacy=widget.getByTestId("performer-tariff-package-legacy");
    const target=widget.getByTestId("performer-tariff-package-target");
    await expect.soft(legacy).toHaveCount(1,{timeout:1200});
    await expect.soft(target).toHaveCount(1,{timeout:1200});
    // Preserve the old title/price editing path even if the package panel is missing (RED).
    const tariffRow=widget.locator("ul.dashboard-list > li").nth(1);
    await tariffRow.getByRole("button",{name:"Изменить",exact:true}).click();
    await tariffRow.getByLabel("Гонорар, ₽").fill("31000");
    await tariffRow.getByRole("button",{name:"Сохранить",exact:true}).click();
    await expect.poll(()=>patches.length).toBe(1);
    expect(patches[0].body).toEqual({title:"Тариф пакета",honorarium_rub:31000});
    await expect(summary).toContainText("Артист A");
    if(!await target.count()){expect(unexpectedWrites).toBe(0);return;}
    await legacy.locator("summary").click();
    await expect(legacy.getByRole("button",{name:"Изменить параметры пакета"})).toHaveCount(0);
    await expect(legacy.getByRole("button",{name:"Очистить пакет"})).toHaveCount(0);
    const invalid=widget.getByTestId("performer-tariff-package-invalid");
    await invalid.locator("summary").click();
    await expect(invalid.getByRole("button",{name:"Изменить параметры пакета"})).toHaveCount(0);
    await expect(invalid.getByRole("button",{name:"Очистить пакет"})).toHaveCount(0);
    await target.locator("summary").click();
    const core=target.getByRole("button",{name:"Изменить параметры пакета"});
    const lists=target.getByRole("button",{name:"Изменить состав и райдер"});
    const save=target.getByRole("button",{name:"Сохранить параметры"});
    const retry=target.getByRole("button",{name:"Повторить загрузку черновика"});
    await expect(target.getByText("Указано 0 из 8",{exact:false})).toBeVisible();
    await core.click();
    await expect(target.getByLabel("Длительность, мин")).toHaveValue("");
    await target.getByLabel("Количество сетов").fill("2");
    await save.click();
    await expect(target.getByRole("alert")).toContainText("Повторите сохранение");
    await expect(target.getByLabel("Количество сетов")).toHaveValue("2");
    expect(patches).toHaveLength(2);
    await save.click();
    await expect(target.getByRole("alert")).toContainText("Сохранено, но");
    await expect(summary).toContainText("Артист A");
    expect(patches).toHaveLength(3);
    const before=reads.length;
    await retry.click();
    await expect(core).toBeEnabled();
    expect(reads.slice(before)).toEqual(["artist-package-a"]);
    expect(patches).toHaveLength(3);
    await lists.click();
    const packageList=target.getByRole("group",{name:"Состав пакета",exact:true});
    await packageList.getByRole("button",{name:"Добавить позицию"}).click();
    await packageList.getByRole("combobox",{name:"Категория"}).selectOption("sound");
    await packageList.getByLabel("Название",{exact:true}).fill("Микшер");
    await packageList.getByRole("combobox",{name:"Условие предоставления"}).selectOption("included");
    for(const width of [320,390,1440]){
      await page.setViewportSize({width,height:width===320?568:844});
      const m=await target.evaluate(el=>({page:document.documentElement.scrollWidth,view:document.documentElement.clientWidth,widget:el.clientWidth,scroll:el.scrollWidth}));
      const inputWidth=(await packageList.getByLabel("Название",{exact:true}).boundingBox())!.width;
      console.log(JSON.stringify({width,...m,inputWidth}));
      expect(inputWidth).toBeGreaterThanOrEqual(110);
      expect(m.page).toBeLessThanOrEqual(m.view+1);expect(m.scroll).toBeLessThanOrEqual(m.widget+1);
      if(width===390){await packageList.getByLabel("Название",{exact:true}).scrollIntoViewIfNeeded();await page.screenshot({path:info.outputPath("package-390.png")});}
    }
    await target.getByRole("button",{name:"Сохранить черновик"}).click();
    await expect(core).toBeEnabled();
    expect(patches[3].body).toEqual({public_package:{version:1,artist:{sets:2},items:[{category:"sound",label:"Микшер",fulfilment:"included"}]}});
    await core.click();
    await target.getByLabel("Длительность, мин").fill("120");
    await save.click();
    await expect(core).toBeEnabled();
    expect(patches[4].body).toEqual({public_package:{version:1,artist:{sets:2},items:[{category:"sound",label:"Микшер",fulfilment:"included"}],duration_minutes:120}});
    await target.getByRole("button",{name:"Очистить пакет"}).click();
    await target.getByRole("button",{name:"Отмена"}).click();
    expect(patches).toHaveLength(5);
    await target.getByRole("button",{name:"Очистить пакет"}).click();
    await target.getByRole("button",{name:"Подтвердить очистку"}).click();
    await expect(target.getByText("Указано 0 из 8",{exact:false})).toBeVisible();
    expect(patches[5].body).toEqual({public_package:null});
    await core.click();
    await target.getByLabel("Количество сетов").fill("5");
    await save.click();
    await expect(target.getByRole("alert")).toContainText("Сохранено, но");
    delayRead=true;
    const late=page.waitForRequest(req=>new URL(req.url()).pathname==="/artists/artist-package-a"&&req.method()==="GET");
    await retry.click();await late;
    await widget.getByTestId("performer-artist-selector").locator("select").selectOption("artist-package-b");
    await expect(summary).toContainText("Артист B");
    await expect(target).toHaveCount(0);
    const other=widget.getByTestId("performer-tariff-package-other");
    await other.locator("summary").click();
    await other.getByRole("button",{name:"Изменить параметры пакета"}).click();
    await expect(other.getByLabel("Количество сетов")).toHaveValue("7");
    await other.getByLabel("Количество сетов").fill("8");
    await other.getByRole("button",{name:"Сохранить параметры"}).click();
    await expect(other.getByRole("button",{name:"Изменить параметры пакета"})).toBeEnabled();
    expect(patches[7]).toEqual({path:"/artists/artist-package-b/tariffs/other",body:{public_package:{version:1,artist:{sets:8}}}});
    releaseRead();
    await page.waitForTimeout(350);
    await expect(summary).toContainText("Артист B");
    await other.getByRole("button",{name:"Изменить параметры пакета"}).click();
    await expect(other.getByLabel("Количество сетов")).toHaveValue("8");
    expect(patches).toHaveLength(8);
    org.role="viewer";
    await page.reload();
    await expect(summary).toContainText("Артист B");
    await expect(other).toHaveCount(0);
    expect(patches).toHaveLength(8);
    expect(patches.slice(1).every(p=>Object.keys(p.body).join(",")==="public_package")).toBe(true);
    expect(unexpectedWrites).toBe(0);expect(errors).toEqual([]);
    console.log(JSON.stringify({patches,reads,unexpectedWrites,errors}));
  }finally{releaseRead();await context.close();}
});
