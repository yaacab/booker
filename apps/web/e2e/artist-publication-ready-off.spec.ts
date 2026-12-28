import { expect, test, type Page } from "@playwright/test";
import { API_BASE, DEMO_ACCOUNTS, fetchMe, getJson, injectSession, login, postJson, register } from "./helpers";

const ready = {
  publication_enabled: false,
  publication_eligible: false,
  publication_reason_codes: ["publication_enabled"],
  publication_state_version: 0,
};
const readyText = "Все условия выполнены. Осталось включить публичную карточку.";

function publicationWidget(page: Page) {
  return page.locator("section.dashboard-widget", {
    has: page.getByRole("heading", { name: "Публикация в каталоге", exact: true }),
  });
}

test("actual complete draft can be explicitly published and removed, with no automatic writes", async ({ page, request, baseURL }) => {
  test.setTimeout(90_000);
  const api = new URL(API_BASE), web = new URL(baseURL!);
  const isolated = (url: URL, defaultPort: string) => url.protocol === "http:" && url.hostname === "127.0.0.1" && !!url.port && url.port !== defaultPort;
  if (process.env.BOOKER_RUNTIME_ENV !== "test" || process.env.BOOKER_ALLOW_DEMO_SEED !== "1" ||
    !process.env.BOOKER_DATABASE_URL?.startsWith("sqlite:////tmp/") ||
    !process.env.BOOKER_UPLOAD_DIR?.startsWith("/tmp/") || !process.env.BOOKER_E2E_TOKEN_CACHE?.startsWith("/tmp/") ||
    process.env.BOOKER_PAYMENT_PROVIDER !== "stub" || process.env.BOOKER_EMAIL_PROVIDER !== "disabled" ||
    (process.env.BOOKER_SMS_PROVIDER || "disabled") !== "disabled" || (process.env.BOOKER_PUSH_PROVIDER || "disabled") !== "disabled" ||
    !isolated(api, "8000") || !isolated(web, "3000") || api.origin === web.origin ||
    process.env.BOOKER_CORS_ORIGINS !== web.origin) throw new Error("Requires isolated synthetic SQLite fixture and disabled delivery");
  const owner = await register(request, "ready-off-" + Date.now() + "@booker.test", "Демо-владелец");
  const org = await postJson<{ id: string }>(request, "/orgs", owner.token, {
    name: "Демо готовый черновик", kind: "artist", city: "Москва",
  });
  const artist = await postJson<{ id: string }>(request, "/artists", owner.token, {
    organization_id: org.id, name: "Демо-артист готовый черновик", category: "dj", city: "Москва",
  }, org.id);
  const path = "/artists/" + artist.id, publication = path + "/publication";
  await postJson(request, path + "/tariffs", owner.token, { title: "Демо-тариф", honorarium_rub: 30000 }, org.id);
  const start = new Date(Date.now() + 45 * 86400_000);
  await postJson(request, "/slots", owner.token, {
    resource_type: "artist", resource_id: artist.id, starts_at: start.toISOString(),
    ends_at: new Date(start.getTime() + 4 * 3_600_000).toISOString(),
  }, org.id);
  const admin = await login(request, DEMO_ACCOUNTS.admin);
  await postJson(request, "/admin/verifications", admin.token, {
    target_type: "artist", target_id: artist.id, approve: true, notes: "Synthetic ready-off publication fixture",
  });
  const evidence = await request.put(API_BASE + path + "/publication-evidence", {
    headers: { Authorization: "Bearer " + owner.token, "X-Booker-Org": org.id },
    data: { media_url: "/design/puzzle-dj.png", media_source_url: "/design/puzzle-dj.png",
      media_rights_status: "owned", rights_attested: true,
      calendar_confirmed_through: new Date(Date.now() + 90 * 86400_000).toISOString() },
  });
  expect(evidence.ok()).toBe(true);
  const privateProfile = () => getJson<unknown>(request, path, owner.token, org.id);
  expect(await privateProfile()).toMatchObject(ready);
  expect((await request.get(API_BASE + path)).status()).toBe(404);

  const writes: unknown[] = [], unexpected: string[] = [];
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.route(url => url.protocol === "http:" || url.protocol === "https:", async route => {
    const req = route.request(), url = new URL(req.url());
    if (![api.origin, web.origin].includes(url.origin)) return route.abort();
    if (["GET", "OPTIONS", "HEAD"].includes(req.method())) return route.continue();
    if (url.origin === api.origin && req.method() === "PUT" && url.pathname === publication) {
      writes.push(req.postDataJSON()); return route.continue();
    }
    if (url.pathname !== "/analytics/events") unexpected.push(req.method() + " " + url.pathname);
    return route.abort();
  });
  await injectSession(page, owner.token, org.id);
  await page.goto("/cabinet/performer");
  await expect(page.getByRole("link", { name: "Настроить профиль", exact: true })).toHaveAttribute("href", "/cabinet/performer/services");
  await expect(page.getByRole("link", { name: "Смотреть профиль", exact: true })).toHaveCount(0);
  await page.getByRole("link", { name: "К публикации", exact: true }).click();
  const widget = publicationWidget(page);
  const toggle = widget.getByTestId("performer-publication-toggle");
  await expect(widget.getByTestId("performer-publication-status")).toContainText("Публичная карточка выключена");
  await expect(toggle).toHaveText("Опубликовать в каталоге");
  expect(writes).toEqual([]);
  expect((await request.get(API_BASE + path)).status()).toBe(404);
  await expect(toggle).toBeEnabled();
  await expect(widget.getByTestId("performer-publication-status")).toContainText(readyText);
  const changed = (enabled: boolean) => page.waitForResponse(res =>
    new URL(res.url()).origin === api.origin && new URL(res.url()).pathname === publication &&
    res.request().method() === "PUT" && res.request().postDataJSON().enabled === enabled);
  const enabled = changed(true);
  await toggle.click();
  expect((await enabled).status()).toBe(200);
  await expect(toggle).toHaveText("Снять с публикации");
  await expect(widget.getByTestId("performer-publication-status")).toContainText("Публичная карточка включена");
  expect(await privateProfile()).toMatchObject({ publication_enabled: true, publication_eligible: true, publication_state_version: 1 });
  expect((await request.get(API_BASE + path)).status()).toBe(200);
  for (const width of [390, 1440]) {
    await page.setViewportSize({width,height:900});
    await expect(page.getByRole("link", { name: "Смотреть профиль", exact: true })).toHaveAttribute("href",path);
    await expect(page.getByRole("link", { name: "Настроить профиль", exact: true })).toHaveCount(0);
  }
  const disabled = changed(false);
  await toggle.click();
  expect((await disabled).status()).toBe(200);
  await expect(toggle).toHaveText("Опубликовать в каталоге");
  await expect(toggle).toBeEnabled();
  expect(await privateProfile()).toMatchObject({ ...ready, publication_state_version: 2 });
  await expect(page.getByRole("link", { name: "Настроить профиль", exact: true })).toHaveAttribute("href", "/cabinet/performer/services");
  await expect(page.getByRole("link", { name: "Смотреть профиль", exact: true })).toHaveCount(0);
  expect((await request.get(API_BASE + path)).status()).toBe(404);
  expect(writes).toEqual([{ enabled: true, state_version: 0 }, { enabled: false, state_version: 1 }]);
  expect(unexpected).toEqual([]);
});

test("mocked publication read permits only exact ready-off owner/admin, not ambiguous data or weaker roles", async ({ browser, baseURL }) => {
  test.setTimeout(90_000);
  const api = new URL(API_BASE), web = new URL(baseURL!);
  expect(api.hostname).toBe("127.0.0.1"); expect(web.hostname).toBe("127.0.0.1");
  const variants = [
    { name: "owner-ready", role: "owner", data: ready, enable: true },
    { name: "admin-ready", role: "admin", data: ready, enable: true },
    { name: "manager-ready", role: "manager", data: ready, enable: false },
    { name: "viewer-ready", role: "viewer", data: ready, enable: false },
    { name: "incomplete", role: "owner", data: { ...ready, publication_reason_codes: ["publication_enabled", "tariff"] }, enable: false },
    { name: "unknown-reason", role: "owner", data: { ...ready, publication_reason_codes: undefined }, enable: false },
    { name: "empty-reason", role: "owner", data: { ...ready, publication_reason_codes: [] }, enable: false },
    { name: "unknown-version", role: "owner", data: { ...ready, publication_state_version: undefined }, enable: false },
    { name: "invalid-version", role: "owner", data: { ...ready, publication_state_version: -1 }, enable: false },
    { name: "unknown-eligibility", role: "owner", data: { ...ready, publication_eligible: undefined }, enable: false },
    { name: "unknown-enabled", role: "owner", data: { ...ready, publication_enabled: undefined }, enable: false },
    { name: "inconsistent-eligible-off", role: "owner", data: { ...ready, publication_eligible: true }, enable: false },
    { name: "published-incomplete", role: "owner", data: { ...ready, publication_enabled: true, publication_reason_codes: ["tariff"], publication_state_version: 7 }, enable: true },
    { name: "published-manager", role: "manager", data: { ...ready, publication_enabled: true, publication_reason_codes: [], publication_state_version: 1 }, enable: false },
    { name: "published-unknown-version", role: "owner", data: { ...ready, publication_enabled: true, publication_state_version: undefined }, enable: false },
  ] as const;
  for (const variant of variants) {
    const org = { id: "publication-fixture-org", name: "Демо-организация", kind: "artist", role: variant.role };
    const artist = { resource_type: "artist", resource_id: "publication-fixture-artist", label: "Демо-артист" };
    const context = await browser.newContext({ baseURL, viewport: { width: 1440, height: 900 }, reducedMotion: "reduce",
      serviceWorkers: "block", proxy: { server: "http://127.0.0.1:9", bypass: "127.0.0.1" } });
    try {
      let writes = 0;
      await context.addInitScript(({origin,id}) => {
        if (location.origin !== origin) return;
        localStorage.setItem("booker.token", "publication-synthetic-session");
        localStorage.setItem("booker.org", id);
      }, { origin: web.origin, id: org.id });
      await context.route(url => url.protocol === "http:" || url.protocol === "https:", async route => {
        const req = route.request(), url = new URL(req.url());
        if (url.origin !== api.origin) return url.origin === web.origin ? route.continue() : route.abort();
        const headers = { "Access-Control-Allow-Origin": web.origin, "Access-Control-Allow-Headers": "authorization,content-type,x-booker-org", "Access-Control-Allow-Methods": "GET,OPTIONS" };
        const reply = (json: unknown, status = 200) => route.fulfill({ headers, json, status });
        if (req.method() === "OPTIONS") return route.fulfill({ headers, status: 204 });
        if (req.method() !== "GET") { if (url.pathname !== "/analytics/events") writes++; return route.abort(); }
        if (url.pathname === "/me") return reply({ email: "demo@example.invalid", organizations: [org], active_organization_id: org.id });
        if (url.pathname.endsWith("/calendar-targets")) return reply({ items: [artist] });
        if (url.pathname.endsWith("/supply-completeness")) return reply({ applicable: true, resource_type: "artist", resource_id: artist.resource_id, score: 88,
          eligible: false, publication_enabled: false, items: [] });
        if (url.pathname === "/artists/" + artist.resource_id) return reply({ id: artist.resource_id, name: artist.label, city: "Москва",
          category: "dj", slots: [], tariffs: [], rider: {}, ...variant.data });
        return reply({ items: [] });
      });
      const page = await context.newPage();
      await page.goto("/cabinet/performer");
      await page.locator("#publication-controls > summary").click();
      const widget = publicationWidget(page), toggle = widget.getByTestId("performer-publication-toggle");
      await expect(widget.getByTestId("performer-publication-status"), variant.name).toBeVisible();
      if (variant.role === "viewer") await expect(toggle, variant.name).toHaveCount(0);
      else if (variant.enable) await expect(toggle, variant.name).toBeEnabled();
      else await expect(toggle, variant.name).toBeDisabled();
      expect(writes, variant.name).toBe(0);
    } finally { await context.close(); }
  }
});

test("publication and share controls use clear premium action states without activating publication", async ({browser,request,baseURL},info)=>{
  test.setTimeout(120_000);
  const api=new URL(API_BASE),web=new URL(baseURL!);
  expect(process.env.BOOKER_RUNTIME_ENV).toBe("test");
  expect(process.env.BOOKER_DATABASE_URL).toMatch(/^sqlite:\/\/\/\/tmp\//);
  expect(api.hostname).toBe("127.0.0.1");expect(web.hostname).toBe("127.0.0.1");
  const admin=await login(request,DEMO_ACCOUNTS.admin);
  for (const kind of ["artist","venue"] as const) {
    const make=async(complete:boolean)=>{
      const owner=await register(request,`button-review-${kind}-${complete}-${Date.now()}@booker.test`,"Демо-владелец");
      const org=await postJson<{id:string}>(request,"/orgs",owner.token,{name:complete?"Готовый черновик":"Неполный черновик",kind,city:"Москва"});
      const resource=await postJson<{id:string;hall_id?:string}>(request,kind==="artist"?"/artists":"/venues",owner.token,{organization_id:org.id,name:kind==="artist"?"Демо артист":"Демо площадка",city:"Москва",...(kind==="artist"?{category:"dj"}:{capacity:80})},org.id);
      const path=(kind==="artist"?"/artists/":"/venues/")+resource.id;
      if(complete){
        await postJson(request,path+"/tariffs",owner.token,{title:"Демо-тариф",honorarium_rub:30000},org.id);
        const start=new Date(Date.now()+45*86400_000);
        await postJson(request,"/slots",owner.token,{resource_type:kind==="artist"?"artist":"hall",resource_id:kind==="artist"?resource.id:resource.hall_id,starts_at:start.toISOString(),ends_at:new Date(start.getTime()+4*3600000).toISOString()},org.id);
        await postJson(request,"/admin/verifications",admin.token,{target_type:kind,target_id:resource.id,approve:true,notes:"Synthetic button review fixture"});
        const headers={Authorization:`Bearer ${owner.token}`,"X-Booker-Org":org.id};
        if(kind==="venue")await expect(await request.put(API_BASE+path+"/photos",{headers,data:{photo_url:"/design/puzzle-venue.png",photo_source_url:"/design/puzzle-venue.png",photo_rights_status:"owned",rights_attested:true,sort_order:0}})).toBeOK();
        await expect(await request.put(API_BASE+path+"/publication-evidence",{headers,data:{calendar_confirmed_through:new Date(Date.now()+90*86400000).toISOString(),...(kind==="artist"?{media_url:"/design/puzzle-dj.png",media_source_url:"/design/puzzle-dj.png",media_rights_status:"owned",rights_attested:true}:{})}})).toBeOK();
      }
      return {owner,org:org.id,path};
    };
    const incomplete=await make(false),complete=await make(true);
    // Locate a real eligible seed in the owner's existing workspaces, without
    // assuming first organization/profile after other tests created drafts.
    const seedOwner=await login(request,DEMO_ACCOUNTS[kind]);
    const candidates=(await fetchMe(request,seedOwner.token)).organizations.filter(o=>o.kind===kind&&o.role==="owner");
    let published:{owner:typeof seedOwner;org:string;path:string}|undefined;
    for(const org of candidates){
      const targets=await getJson<{items:{resource_id:string;venue_id?:string}[]}>(request,`/organizations/${org.id}/calendar-targets`,seedOwner.token,org.id);
      for(const t of targets.items){
        const id=kind==="artist"?t.resource_id:t.venue_id;if(!id)continue;
        const path=(kind==="artist"?"/artists/":"/venues/")+id;
        if((await request.get(API_BASE+path)).status()===200){published={owner:seedOwner,org:org.id,path};break;}
      }
      if(published)break;
    }
    expect(published).toBeTruthy();
    const fixtures=[{...incomplete,state:"incomplete"},{...complete,state:"ready-off"},{...published!,state:"published"}];
    for(const viewport of [{width:390,height:844},{width:1440,height:900}])for(const fixture of fixtures){
      const before=await getJson<{publication_enabled:boolean;publication_eligible:boolean;publication_state_version:number;publication_reason_codes:string[]}>(request,fixture.path,fixture.owner.token,fixture.org);
      expect(before.publication_enabled).toBe(fixture.state==="published");
      expect(before.publication_eligible).toBe(fixture.state==="published");
      if(fixture.state==="ready-off")expect(before.publication_reason_codes).toEqual(["publication_enabled"]);
      const guest=(await request.get(API_BASE+fixture.path)).status();expect(guest).toBe(fixture.state==="published"?200:404);
      const context=await browser.newContext({baseURL,viewport,reducedMotion:"reduce",serviceWorkers:"block",proxy:{server:"http://127.0.0.1:9",bypass:"127.0.0.1"}});
      const writes:string[]=[];let qrRequests=0;
      try{
        await context.route(url=>url.protocol==="http:"||url.protocol==="https:",async route=>{
          const req=route.request(),u=new URL(req.url());
          if(u.hostname==="api.qrserver.com"){qrRequests++;return route.fulfill({status:503,body:"Synthetic QR failure",headers:{"Cache-Control":"no-store"}});}
          if(![api.origin,web.origin].includes(u.origin))return route.abort();
          if(["GET","HEAD","OPTIONS"].includes(req.method()))return route.continue();
          if(!["/analytics/events","/promo/events"].includes(u.pathname))writes.push(req.method()+" "+u.pathname);
          return route.abort();
        });
        const page=await context.newPage();const errors:string[]=[];page.on("pageerror",e=>errors.push(e.message));
        await injectSession(page,fixture.owner.token,fixture.org);await page.goto(kind==="artist"?"/cabinet/performer":"/cabinet/venue");
        const prefix=kind==="artist"?"performer":"venue";
        const status=page.getByTestId(prefix+"-publication-status");
        if(kind==="artist"){
          await expect(status).toBeAttached();
          if(fixture.state==="published")await page.locator("#publication-controls > summary").click();
          else await page.getByRole("link",{name:"К публикации",exact:true}).click();
        }
        const widget=publicationWidget(page),toggle=widget.getByTestId(prefix+"-publication-toggle");
        const save=widget.getByTestId(prefix+"-publication-evidence-form").getByRole("button",{name:"Сохранить доказательства"});
        await expect(toggle).toHaveText(fixture.state==="published"?"Снять с публикации":"Опубликовать в каталоге");
        if(fixture.state==="incomplete")await expect(toggle).toBeDisabled();else await expect(toggle).toBeEnabled();
        const measure=async(control:import("@playwright/test").Locator)=>{
          return control.evaluate(el=>{
            const r=el.getBoundingClientRect(),s=getComputedStyle(el),rgb=(v:string)=>v.match(/\d+(?:\.\d+)?/g)!.slice(0,3).map(Number),
              lum=(a:number[])=>a.map(v=>v/255).map(v=>v<=.04045?v/12.92:((v+.055)/1.055)**2.4).reduce((sum,v,i)=>sum+v*[.2126,.7152,.0722][i],0);
            const a=lum(rgb(s.color)),b=lum(rgb(s.backgroundColor)),hit=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2);
            return {width:r.width,height:r.height,background:s.backgroundColor,color:s.color,opacity:s.opacity,contrast:(Math.max(a,b)+.05)/(Math.min(a,b)+.05),focusVisible:el.matches(":focus-visible"),outline:s.outlineStyle,outlineWidth:s.outlineWidth,hit:!!hit&&el.contains(hit),doc:document.documentElement.scrollWidth};
          });
        };
        for(const control of [save,toggle]){
          const m=await measure(control);expect.soft(m.height).toBeGreaterThanOrEqual(44);expect.soft(m.doc).toBe(viewport.width);
          if(!(await control.isDisabled()))expect.soft(m.contrast).toBeGreaterThanOrEqual(4.5);
        }
        const sm=await measure(save),tm=await measure(toggle);
        console.log(JSON.stringify({kind,width:viewport.width,state:fixture.state,save:sm,toggle:tm}));
        expect.soft(sm.background).toBe("rgb(251, 248, 243)");
        expect.soft(tm.background).toBe(fixture.state==="ready-off"?"rgb(128, 96, 30)":fixture.state==="published"?"rgb(251, 248, 243)":"rgb(236, 223, 201)");
        if(fixture.state==="incomplete"){expect.soft(tm.opacity).toBe("1");expect.soft(tm.contrast).toBeGreaterThanOrEqual(4.5);}
        // Read-only keyboard path from the last field into both actions.
        const calendar=widget.getByTestId(prefix+"-publication-evidence-form").getByLabel("Календарь, дней вперёд");
        await save.evaluate(el=>el.scrollIntoView({block:"center",behavior:"instant"}));await calendar.focus();await page.keyboard.press("Tab");await expect(save).toBeFocused();
        let focused=await measure(save);expect.soft(focused.focusVisible).toBe(true);expect.soft(focused.hit).toBe(true);expect.soft(focused.outline).toBe("solid");
        if(fixture.state!=="incomplete"){await page.keyboard.press("Tab");await expect(toggle).toBeFocused();focused=await measure(toggle);expect.soft(focused.focusVisible).toBe(true);expect.soft(focused.hit).toBe(true);expect.soft(focused.outline).toBe("solid");}
        await toggle.evaluate(el=>el.scrollIntoView({block:"center",behavior:"instant"}));
        await page.screenshot({path:info.outputPath(`${kind}-${viewport.width}-${fixture.state}-publication.png`),animations:"disabled"});
        if(fixture.state==="published"){
          await page.goto(fixture.path+"/share");const card=page.getByRole("region",{name:"Карточка для отправки"});
          await expect(card.getByText("QR-код не загрузился. Воспользуйтесь ссылкой.")).toBeVisible();
          const modes=card.getByRole("group",{name:"Способ отправки"}),qr=modes.getByRole("button",{name:"QR-код"}),link=modes.getByRole("button",{name:"Ссылка",exact:true}),copy=card.getByRole("button",{name:"Скопировать ссылку"}),open=card.getByRole("link",{name:"Открыть профиль"});
          await expect(qr).toHaveAttribute("aria-pressed","true");await expect(open).toHaveAttribute("href",fixture.path);
          const pm=await measure(qr),lm=await measure(link),cm=await measure(copy),om=await measure(open);
          console.log(JSON.stringify({kind,width:viewport.width,state:"promo-qr-failure",qr:pm,link:lm,copy:cm,open:om,qrRequests}));
          for(const m of [pm,lm,cm,om]){expect.soft(m.height).toBeGreaterThanOrEqual(44);expect.soft(m.doc).toBe(viewport.width);}
          for(const m of [pm,lm,cm,om])expect.soft(m.contrast).toBeGreaterThanOrEqual(4.5);
          expect.soft(pm.background).toBe("rgb(128, 96, 30)");expect.soft(lm.background).toBe("rgb(251, 248, 243)");expect.soft(cm.background).toBe("rgb(128, 96, 30)");
          await qr.evaluate(el=>el.scrollIntoView({block:"center",behavior:"instant"}));await link.focus();await page.keyboard.press("Tab");await expect(qr).toBeFocused();
          focused=await measure(qr);expect.soft(focused.focusVisible).toBe(true);expect.soft(focused.hit).toBe(true);expect.soft(focused.outline).toBe("solid");
          await page.screenshot({path:info.outputPath(`${kind}-${viewport.width}-promo-qr-failure.png`),animations:"disabled"});
          await link.click();await expect(link).toHaveAttribute("aria-pressed","true");
          await expect(card.getByLabel("Ссылка на профиль")).toHaveValue(new RegExp(fixture.path+"\\?utm_source=booker_share&utm_medium=link"));
          await page.screenshot({path:info.outputPath(`${kind}-${viewport.width}-promo-link.png`),animations:"disabled"});
        }
        expect(writes).toEqual([]);expect.soft(errors).toEqual([]);
      }finally{await context.close();}
      expect(await getJson(request,fixture.path,fixture.owner.token,fixture.org)).toEqual(before);
      expect((await request.get(API_BASE+fixture.path)).status()).toBe(guest);
    }
  }
});
