import { expect, test, type APIResponse, type Response } from "@playwright/test";
import { API_BASE, DEMO_ACCOUNTS, fetchMe, injectSession, login } from "./helpers";

async function successful(response: APIResponse, label: string) {
  expect(response.ok(), `${label}: HTTP ${response.status()}`).toBe(true);
  return response.json();
}

type PrivatePreview = {
  enabled: boolean;
  preview: { id: string; title: string; honorarium_rub: number; public_package: unknown };
  preview_digest: string;
  revision: string | null;
};

test("real artist owner private package and disclosure consent remain private, exact and revocable", async ({ page, request, baseURL }, info) => {
  test.setTimeout(120_000);
  const api = new URL(API_BASE);
  const web = new URL(baseURL!);
  const isIsolated = (url: URL, ordinaryPort: string) => url.protocol === "http:" && url.hostname === "127.0.0.1" && !!url.port && url.port !== ordinaryPort;
  if (process.env.BOOKER_RUNTIME_ENV !== "test" || process.env.BOOKER_ALLOW_DEMO_SEED !== "1" ||
      !process.env.BOOKER_DATABASE_URL?.startsWith("sqlite:////tmp/") ||
      !process.env.BOOKER_UPLOAD_DIR?.startsWith("/tmp/") ||
      !process.env.BOOKER_E2E_TOKEN_CACHE?.startsWith("/tmp/") ||
      process.env.BOOKER_PAYMENT_PROVIDER !== "stub" || process.env.BOOKER_EMAIL_PROVIDER !== "disabled" ||
      (process.env.BOOKER_SMS_PROVIDER || "disabled") !== "disabled" || (process.env.BOOKER_PUSH_PROVIDER || "disabled") !== "disabled" ||
      !isIsolated(api,"8000") || !isIsolated(web,"3000") || api.origin === web.origin ||
      process.env.BOOKER_CORS_ORIGINS !== web.origin) {
    throw new Error("Private disclosure fixture requires isolated loopback test SQLite, token cache, uploads and disabled delivery");
  }

  // Synthetic owner fixture only. The actual package is saved later through the UI.
  const owner = await login(request, DEMO_ACCOUNTS.artist);
  const admin = await login(request, DEMO_ACCOUNTS.admin);
  // calendar-targets currently returns the first artist in each organization.
  // A fresh synthetic workspace makes this profile the actual cabin target.
  const org = await successful(await request.post(`${API_BASE}/orgs`, {
    headers: { Authorization: `Bearer ${owner.token}` },
    data: { name: "Synthetic consent artist workspace", kind: "artist", city: "Москва", confirm_another_workspace: true },
  }), "create isolated synthetic artist workspace");
  const membership = (await fetchMe(request, owner.token)).organizations.find(item => item.id === org.id);
  expect(membership?.kind).toBe("artist");
  expect(membership?.role).toBe("owner");
  const headers = { Authorization: `Bearer ${owner.token}`, "X-Booker-Org": org.id };
  const name = "Synthetic Private Disclosure Artist";
  const title = "Synthetic Private Disclosure Tariff";
  const profile = await successful(await request.post(`${API_BASE}/artists`, {headers,data:{
    organization_id:org.id,name,category:"dj",city:"Москва",
  }}), "create synthetic artist");
  const artistId = profile.id as string;
  const targets = await successful(await request.get(`${API_BASE}/organizations/${org.id}/calendar-targets`, {headers}), "read exact isolated artist target");
  expect(targets.items).toEqual([{resource_type:"artist",resource_id:artistId,label:name}]);
  const path = `/artists/${artistId}`;
  const start = new Date(Date.now()+45*86_400_000);
  await successful(await request.post(`${API_BASE}/slots`, {headers,data:{
    resource_type:"artist",resource_id:artistId,starts_at:start.toISOString(),
    ends_at:new Date(start.getTime()+4*3_600_000).toISOString(),
  }}), "create synthetic calendar slot");
  const tariff = await successful(await request.post(`${API_BASE}${path}/tariffs`, {headers,data:{
    title,honorarium_rub:30000,
  }}), "create ordinary tariff");
  const tariffId = tariff.id as string;
  const tariffPath = `${path}/tariffs/${tariffId}`;
  const disclosurePath = `${tariffPath}/package-disclosure`;
  await successful(await request.post(`${API_BASE}/admin/verifications`, {
    headers:{Authorization:`Bearer ${admin.token}`},data:{
      target_type:"artist",target_id:artistId,approve:true,notes:"Synthetic private disclosure fixture",
    },
  }),"approve synthetic artist");
  await successful(await request.put(`${API_BASE}${path}/publication-evidence`, {headers,data:{
    media_url:"/design/puzzle-dj.png",media_source_url:"/design/puzzle-dj.png",media_rights_status:"owned",rights_attested:true,
    calendar_confirmed_through:new Date(Date.now()+90*86_400_000).toISOString(),
  }}),"record synthetic publication evidence");
  await successful(await request.put(`${API_BASE}${path}/publication`, {headers,data:{
    enabled:true,state_version:0,
  }}),"publish synthetic ordinary profile");

  const packageValue = {version:1,artist:{sets:2}};
  const getTariff = async (privateRead:boolean) => {
    const response=await request.get(`${API_BASE}${path}`,privateRead?{headers}:{});
    const body=await successful(response,privateRead?"owner profile read":"guest profile read");
    const row=body.tariffs.find((item:{id:string})=>item.id===tariffId);
    expect(row).toBeTruthy();
    if(privateRead)expect(response.headers()["cache-control"]).toContain("no-store");
    return row;
  };
  const expectPublic = async (price:number) => {
    const row=await getTariff(false);
    expect(row).toEqual({id:tariffId,title,honorarium_rub:price});
    expect(row.public_package).toBeUndefined();
    expect(row.published_package).toBeUndefined();
  };
  const previewRead = async (response:Response):Promise<PrivatePreview> => {
    expect(response.status()).toBe(200);
    expect(response.headers()["cache-control"]).toContain("no-store");
    const read=await response.json() as PrivatePreview;
    expect(read.preview_digest).toMatch(/^[a-f0-9]{64}$/);
    expect(read.revision===null||/^[a-f0-9-]{36}$/.test(read.revision)).toBeTruthy();
    expect(read.preview.id).toBe(tariffId);
    expect(read.preview.title).toBe(title);
    expect(read.preview.public_package).toEqual(packageValue);
    return read;
  };
  await expectPublic(30000);
  expect((await getTariff(true)).public_package).toBeNull();

  const calls:{method:string;path:string;body?:unknown}[]=[];
  let unexpectedWrites=0;
  // Only this synthetic tariff's explicit PATCH / disclosure PUT may mutate.
  // Analytics is blocked too; no external requests or other writes are sent.
  await page.route(url=>url.protocol==="http:"||url.protocol==="https:",async route=>{
    const req=route.request(),url=new URL(req.url()),method=req.method();
    if(url.origin!==api.origin&&url.origin!==web.origin)return route.abort();
    if(["GET","OPTIONS"].includes(method)){
      if(method==="GET"&&url.origin===api.origin&&url.pathname===disclosurePath)
        calls.push({method,path:url.pathname});
      return route.continue();
    }
    if(url.origin===api.origin&&((method==="PATCH"&&url.pathname===tariffPath)||(method==="PUT"&&url.pathname===disclosurePath))){
      calls.push({method,path:url.pathname,body:req.postDataJSON()});
      return route.continue();
    }
    if(url.origin===api.origin&&url.pathname==="/analytics/events")return route.abort();
    unexpectedWrites++;return route.abort();
  });
  const match=(response:Response,method:string,target:string)=>
    new URL(response.url()).origin===api.origin&&new URL(response.url()).pathname===target&&response.request().method()===method;
  const puts=()=>calls.filter(call=>call.method==="PUT");
  const patches=()=>calls.filter(call=>call.method==="PATCH");
  const getCount=()=>calls.filter(call=>call.method==="GET").length;

  await page.setViewportSize({width:390,height:844});
  await page.emulateMedia({reducedMotion:"reduce"});
  await injectSession(page,owner.token,org.id);
  await page.goto("/cabinet/performer/services");
  const widget=page.locator("section.dashboard-widget",{has:page.getByRole("heading",{name:"Витрина и райдер"})});
  await expect(widget.getByTestId("performer-portfolio-summary")).toContainText(name);
  const draft=widget.getByTestId(`performer-tariff-package-${tariffId}`);
  const disclosure=widget.getByTestId(`performer-tariff-disclosure-${tariffId}`);
  await expect(draft).toHaveCount(1);
  await expect(disclosure).toHaveCount(1);
  expect(getCount()).toBe(0);expect(puts()).toHaveLength(0);
  await draft.locator("summary").click();
  await draft.getByRole("button",{name:"Изменить параметры пакета"}).click();
  await draft.getByLabel("Количество сетов").fill("2");
  const saved=page.waitForResponse(response=>match(response,"PATCH",tariffPath));
  await draft.getByRole("button",{name:"Сохранить параметры"}).click();
  expect((await saved).status()).toBe(200);
  await expect(draft.getByRole("button",{name:"Изменить параметры пакета"})).toBeEnabled();
  expect(patches().map(call=>call.body)).toEqual([{public_package:packageValue}]);
  const privateAfterSave=await getTariff(true);
  expect(privateAfterSave).toMatchObject({id:tariffId,title,honorarium_rub:30000,public_package:packageValue});
  await expectPublic(30000);
  expect(getCount()).toBe(0);expect(puts()).toHaveLength(0);

  const openPreview=async()=>{
    if(await disclosure.evaluate(el=>(el as HTMLDetailsElement).open)){
      await disclosure.locator("summary").click();
      await expect(disclosure).not.toHaveAttribute("open","");
    }
    const response=page.waitForResponse(r=>match(r,"GET",disclosurePath));
    await disclosure.locator("summary").click();
    return previewRead(await response);
  };
  const checkbox=disclosure.getByRole("checkbox");
  const enable=disclosure.getByRole("button",{name:"Подтвердить согласие на будущий показ"});
  const initial=await openPreview();
  expect(initial.enabled).toBe(false);
  expect(initial.preview.honorarium_rub).toBe(30000);
  await expect(checkbox).not.toBeChecked();await expect(enable).toBeDisabled();
  expect(getCount()).toBe(1);expect(puts()).toHaveLength(0);
  const consent=async(before:PrivatePreview)=>{
    await expect(checkbox).not.toBeChecked();await expect(enable).toBeDisabled();
    await checkbox.check();
    const put=page.waitForResponse(r=>match(r,"PUT",disclosurePath));
    const refreshed=page.waitForResponse(r=>match(r,"GET",disclosurePath));
    await enable.click();
    const receipt=await put;
    expect(receipt.status()).toBe(200);expect(await receipt.json()).toEqual({enabled:true});
    const after=await previewRead(await refreshed);
    expect(after.enabled).toBe(true);expect(after.preview_digest).toBe(before.preview_digest);
    expect(after.revision).not.toBe(before.revision);
    expect(puts().at(-1)?.body).toEqual({enabled:true,expected_preview_digest:before.preview_digest,expected_revision:before.revision});
    await expect(disclosure.getByText("Согласие на будущий показ сохранено.",{exact:true})).toBeVisible();
    return after;
  };
  const approved=await consent(initial);
  expect(puts()).toHaveLength(1);
  await expectPublic(30000);

  // Explicit synthetic legacy price edit invalidates actual stored disclosure.
  const price=widget.locator("ul.dashboard-list > li").first();
  await expect(price).toContainText(title);
  await price.getByRole("button",{name:"Изменить",exact:true}).click();
  await price.getByLabel("Гонорар, ₽").fill("31000");
  const priceSaved=page.waitForResponse(r=>match(r,"PATCH",tariffPath));
  await price.getByRole("button",{name:"Сохранить",exact:true}).click();
  expect((await priceSaved).status()).toBe(200);
  await expect(widget.getByTestId("performer-portfolio-summary")).toContainText(name);
  await expect(price).toContainText("31 000 ₽");
  expect(patches().map(call=>call.body)).toEqual([{public_package:packageValue},{title,honorarium_rub:31000}]);
  expect(puts()).toHaveLength(1);
  const stale=await request.put(`${API_BASE}${disclosurePath}`, {headers,data:{
    enabled:true,expected_preview_digest:approved.preview_digest,expected_revision:approved.revision,
  }});
  expect(stale.status()).toBe(409);
  const fresh=await openPreview();
  expect(fresh.enabled).toBe(false);
  expect(fresh.preview.honorarium_rub).toBe(31000);
  expect(fresh.preview_digest).not.toBe(approved.preview_digest);
  expect(fresh.revision).not.toBe(approved.revision);
  await expect(checkbox).not.toBeChecked();await expect(enable).toBeDisabled();
  expect(puts()).toHaveLength(1);
  await consent(fresh);
  expect(puts()).toHaveLength(2);
  await expectPublic(31000);

  const revoke=disclosure.getByRole("button",{name:"Отозвать согласие",exact:true});
  await revoke.click();
  await disclosure.getByRole("button",{name:"Отмена",exact:true}).click();
  expect(puts()).toHaveLength(2);
  await revoke.click();
  const revoked=page.waitForResponse(r=>match(r,"PUT",disclosurePath));
  const reloaded=page.waitForResponse(r=>match(r,"GET",disclosurePath));
  await disclosure.getByRole("button",{name:"Подтвердить отзыв согласия"}).click();
  const receipt=await revoked;expect(receipt.status()).toBe(200);expect(await receipt.json()).toEqual({enabled:false});
  const disabled=await previewRead(await reloaded);
  expect(disabled.enabled).toBe(false);
  expect(puts().at(-1)?.body).toEqual({enabled:false});
  await expect(checkbox).not.toBeChecked();await expect(enable).toBeDisabled();
  expect(puts()).toHaveLength(3);
  await expectPublic(31000);
  expect(await getTariff(true)).toMatchObject({title,honorarium_rub:31000,public_package:packageValue});
  await checkbox.scrollIntoViewIfNeeded();
  await page.screenshot({path:info.outputPath("performer-private-disclosure-real.png")});
  expect(unexpectedWrites).toBe(0);
  expect(patches()).toHaveLength(2);
  console.log(JSON.stringify({packageWrites:patches().length,consentWrites:puts().length,previewReads:getCount(),staleStatus:stale.status(),unexpectedWrites}));
});

test("owner-reviewed private tariff preview stays compact and exact on mobile and desktop", async ({ browser,request,baseURL },info) => {
  test.setTimeout(120_000);
  const api = new URL(API_BASE), web = new URL(baseURL!);
  expect(process.env.BOOKER_RUNTIME_ENV).toBe("test");
  expect(process.env.BOOKER_DATABASE_URL).toMatch(/^sqlite:\/\/\/\/tmp\//);
  expect(api.hostname).toBe("127.0.0.1"); expect(web.hostname).toBe("127.0.0.1");
  for (const role of ["artist","venue"] as const) {
    const owner = await login(request, DEMO_ACCOUNTS[role]);
    const org = await successful(await request.post(API_BASE+"/orgs", {headers:{Authorization:`Bearer ${owner.token}`},data:{
      name:`Демо частного предпросмотра ${role}`,kind:role,city:"Москва",confirm_another_workspace:true,
    }}),"create isolated review workspace");
    const headers = {Authorization:`Bearer ${owner.token}`,"X-Booker-Org":org.id};
    const title=role==="artist"?"Демо-тариф артиста":"Демо-тариф площадки";
    const profilePath=role==="artist"?"/artists":"/venues";
    const profile=await successful(await request.post(API_BASE+profilePath,{headers,data:{
      organization_id:org.id,name:role==="artist"?"Демо артист":"Демо площадка",city:"Москва",
      ...(role==="artist"?{category:"dj"}:{capacity:100}),
    }}),"create private fixture profile");
    const path=profilePath+"/"+profile.id;
    const hall=role==="venue"?await successful(await request.post(API_BASE+path+"/halls",{headers,data:{name:"Демо-зал",capacity:120}}),"create exact review hall"):null;
    const packageValue={
      version:1,tariff_unit:role==="artist"?"set":"event",duration_minutes:120,
      ...(role==="artist"?{artist:{performers:2,sets:3,setup_minutes:40}}:{venue:{hall_id:hall.id,guest_limit:100,rental_minutes:180,access_minutes:30}}),
      items:[{category:"sound",label:"Микшер и акустика",fulfilment:"included",quantity:2,note:"Две позиции"}],
      technical_rider_summary:[{category:"light",label:"Свет",fulfilment:"paid_extra",basis:"за комплект",extra_amount_rub:5000}],
      hospitality_rider_summary:[{category:"hospitality",label:"Гримёрная",fulfilment:"customer_provides"}],
    };
    const tariff=await successful(await request.post(API_BASE+path+"/tariffs",{headers,data:{ title,honorarium_rub:role==="artist"?30000:80000,public_package:packageValue }}),"save private package fixture");
    const disclosurePath=path+"/tariffs/"+tariff.id+"/package-disclosure";
    const before=await successful(await request.get(API_BASE+disclosurePath,{headers}),"actual private preview");
    expect(before).toMatchObject({enabled:false,preview:{id:tariff.id,title,public_package:packageValue}});
    expect((await request.get(API_BASE+path)).status()).toBe(404);
    for (const viewport of [{width:320,height:720},{width:390,height:844},{width:1440,height:900}]) {
      const context=await browser.newContext({baseURL,viewport,reducedMotion:"reduce",serviceWorkers:"block",proxy:{server:"http://127.0.0.1:9",bypass:"127.0.0.1"}});
      let writes=0;
      try {
        await context.route(url=>url.protocol==="http:"||url.protocol==="https:",async route=>{
          const u=new URL(route.request().url()),method=route.request().method();
          if (u.origin===web.origin) return route.continue();
          if (u.origin!==api.origin) return route.abort();
          if (u.pathname==="/analytics/events"&&method==="POST")return route.fulfill({status:204,headers:{"access-control-allow-origin":web.origin}});
          if (!["GET","OPTIONS"].includes(method)){writes++;return route.abort();}
          return route.continue();
        });
        const page=await context.newPage();const errors:string[]=[];page.on("pageerror",e=>errors.push(e.message));
        await injectSession(page,owner.token,org.id);
        await page.goto(role==="artist"?"/cabinet/performer/services":"/cabinet/venue/halls");
        const row=role==="artist"?page.getByTestId(`performer-tariff-disclosure-${tariff.id}`):page.locator(".venue-tariffs > ul > li").filter({hasText:title});
        await row.locator("summary").filter({hasText:/Согласие на/}).click();
        const panel=row.getByRole("region",{name:"Согласие на показ пакета",exact:true});
        const preview=panel.getByRole("region",{name:"Точный частный предпросмотр пакета"});
        const checkbox=panel.getByRole("checkbox");
        const enable=panel.getByRole("button",{name:"Подтвердить согласие на будущий показ"});
        await expect(preview.getByRole("heading",{name:title})).toBeVisible();
        for(const text of ["Микшер и акустика","Две позиции","За доплату","за комплект","5 000 ₽","Гримёрная","Предоставляет заказчик","Состав пакета","Технический райдер","Бытовой райдер",...(role==="artist"?["Количество исполнителей","Количество сетов","Монтаж и настройка, мин"]:["Демо-зал","Ограничение гостей","Время аренды, мин","Время доступа, мин"])])await expect(preview.getByText(text,{exact:true}).first()).toBeVisible();
        await expect(checkbox).not.toBeChecked();await expect(enable).toBeDisabled();
        const geometry=await panel.evaluate(el=>{
          const preview=el.querySelector('section[aria-label="Точный частный предпросмотр пакета"]')!;
          const item=preview.querySelector("li.card")!;
          const button=el.querySelector("button[disabled]")!;
          const rect=(e:Element)=>{const r=e.getBoundingClientRect();return {width:r.width,height:r.height,padding:parseFloat(getComputedStyle(e).paddingLeft)};};
          return {panel:rect(el),preview:rect(preview),item:rect(item),button:rect(button),doc:document.documentElement.scrollWidth,viewport:innerWidth};
        });
        console.log(JSON.stringify({role,width:viewport.width,state:"unchecked",geometry}));
        expect.soft(geometry.doc).toBe(viewport.width);
        expect.soft(geometry.button.height).toBeGreaterThanOrEqual(44);
        if(viewport.width<768){expect.soft(geometry.panel.padding).toBeLessThanOrEqual(12);expect.soft(geometry.preview.padding).toBeLessThanOrEqual(12);expect.soft(geometry.item.padding).toBeLessThanOrEqual(12);}
        const consentText=(await checkbox.evaluate(el=>el.closest("label")?.textContent||"")).trim();
        expect.soft(consentText.length).toBeLessThanOrEqual(125);
        expect.soft(consentText).toMatch(/эту версию/);
        expect.soft(consentText).toMatch(/будущий показ именно этих сведений заказчикам/);
        expect.soft(consentText).toMatch(/личных и закрытых данных/i);
        expect.soft(await panel.innerText()).toMatch(/согласие можно отозвать в любой момент/i);
        await preview.evaluate(el=>el.scrollIntoView({block:"start",behavior:"instant"}));
        await page.screenshot({path:info.outputPath(`${role}-${viewport.width}-preview.png`),animations:"disabled"});
        await enable.evaluate(el=>el.scrollIntoView({block:"center",behavior:"instant"}));
        await page.screenshot({path:info.outputPath(`${role}-${viewport.width}-unchecked.png`),animations:"disabled"});
        await checkbox.check();await expect(enable).toBeEnabled();
        expect.soft(await enable.getByText("✓",{exact:true}).count()).toBe(1);
        const selected=await enable.evaluate(el=>{
          const s=getComputedStyle(el),r=el.getBoundingClientRect();
          const rgb=(v:string)=>v.match(/\d+(?:\.\d+)?/g)!.slice(0,3).map(Number);
          const l=(a:number[])=>a.map(v=>v/255).map(v=>v<=.04045?v/12.92:((v+.055)/1.055)**2.4).reduce((sum,v,i)=>sum+v*[.2126,.7152,.0722][i],0);
          const a=l(rgb(s.color)),b=l(rgb(s.backgroundColor));return {height:r.height,color:s.color,background:s.backgroundColor,contrast:(Math.max(a,b)+.05)/(Math.min(a,b)+.05)};
        });
        console.log(JSON.stringify({role,width:viewport.width,state:"checked",selected}));
        expect.soft(selected.height).toBeGreaterThanOrEqual(44);expect.soft(selected.contrast).toBeGreaterThanOrEqual(4.5);
        await page.screenshot({path:info.outputPath(`${role}-${viewport.width}-checked.png`),animations:"disabled"});
        await checkbox.uncheck();await expect(enable).toBeDisabled();
        expect(writes).toBe(0);expect.soft(errors).toEqual([]);
      }finally{await context.close();}
    }
    expect(await successful(await request.get(API_BASE+disclosurePath,{headers}),"unchanged exact private preview")).toEqual(before);
    expect((await request.get(API_BASE+path)).status()).toBe(404);
  }
});
