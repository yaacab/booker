import { expect, test } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { DEMO_ACCOUNTS, fetchMe, injectSession, login, postJson } from "./helpers";
import { API_BASE } from "./helpers";

for (const kind of ["artists", "venues"] as const) {
  test(`${kind} public profile distinguishes unavailable reads from genuine 404 and retries`, async ({ browser, request, baseURL }, info) => {
    test.setTimeout(60_000);
    expect(process.env.BOOKER_RUNTIME_ENV).toBe("test");
    expect(process.env.BOOKER_DATABASE_URL).toMatch(/^sqlite:\/\/\/\/tmp\//);
    expect(new URL(API_BASE).hostname).toBe("127.0.0.1");
    expect(new URL(baseURL!).hostname).toBe("127.0.0.1");
    const catalogResponse = await request.get(`${API_BASE}/catalog/search?city=Москва`);
    expect(catalogResponse.status()).toBe(200);
    const catalog = await catalogResponse.json() as { items: { id: string; name: string }[]; venues: { id: string; name: string }[] };
    const profile = (kind === "artists" ? catalog.items : catalog.venues).find(item => item.name === (kind === "artists" ? "DJ Nova" : "Клуб Сигнал"))!;
    expect(profile).toBeTruthy();
    const profilePath = `/${kind}/${profile.id}`;
    const actualResponse = await request.get(API_BASE + profilePath);
    expect(actualResponse.status()).toBe(200);
    const actual = await actualResponse.json() as { slots: { id: string; starts_at: string; ends_at: string; status: string }[] };
    const future = actual.slots.find(slot => slot.status === "open" && new Date(slot.ends_at).getTime() > Date.now())!;
    expect(future).toBeTruthy();
    const day = new Intl.DateTimeFormat("en-CA", { year: "numeric", month: "2-digit", day: "2-digit", timeZone: "Europe/Moscow" }).format(new Date(future.starts_at));
    const query = new URLSearchParams({ date: day, city: "Москва", slot: future.id }).toString();
    const pagePath = profilePath + "?" + query;
    const context = await browser.newContext({ baseURL, viewport: { width: 390, height: 844 }, serviceWorkers: "block", proxy: { server: "http://127.0.0.1:9", bypass: "127.0.0.1" } });
    try {
      let mode: "503" | "network" | "403" | "ok" = "503";
      let reads = 0, writes = 0;
      let gate: Promise<void> | undefined, release: (() => void) | undefined;
      const headers: { authorization?: string; "x-booker-org"?: string }[] = [];
      await context.route(url => url.protocol === "http:" || url.protocol === "https:", async route => {
        const url = new URL(route.request().url());
        if (url.origin === new URL(API_BASE).origin) {
          if (!["GET", "OPTIONS"].includes(route.request().method()) && url.pathname !== "/analytics/events") { writes++; return route.abort(); }
          if (url.pathname === profilePath && route.request().method() === "GET") {
            reads++; headers.push(route.request().headers());
            if (mode === "network") return route.abort("failed");
            if (mode === "503" || mode === "403") return route.fulfill({ status: Number(mode), json: { detail: "Synthetic failure" }, headers: { "Access-Control-Allow-Origin": new URL(baseURL!).origin } });
            if (gate) await gate;
          }
          return route.continue();
        }
        return url.origin === new URL(baseURL!).origin ? route.continue() : route.abort();
      });
      const page = await context.newPage();
      const pageErrors: string[] = [];
      page.on("pageerror", error => pageErrors.push(error.message));
      const main = page.locator("main.public-profile-reference");
      const retry = main.getByRole("button", { name: "Повторить загрузку профиля" });
      for (const failure of ["503", "network"] as const) {
        mode = failure;
        const before = reads;
        await page.goto(pagePath);
        await expect.poll(() => reads).toBeGreaterThan(before);
        // The old UI incorrectly said 'not found' for 503 and exposed raw fetch failure for network.
        await expect.soft(main.getByRole("alert")).toContainText("Временно не удалось загрузить профиль", { timeout: 3000 });
        expect.soft(await main.getByText(kind === "artists" ? "Не найден" : "Не найдена", { exact: true }).count()).toBe(0);
        expect.soft(await retry.count()).toBe(1);
        await expect(main.locator(".profile-primary-action")).toHaveCount(0);
        await page.screenshot({ path: info.outputPath(`${failure}-error.png`) });
        if (!(await retry.count())) continue;
        mode = "ok"; gate = new Promise<void>(resolve => { release = resolve; });
        const requested = page.waitForRequest(req => new URL(req.url()).pathname === profilePath && req.method() === "GET");
        await retry.click(); await requested;
        await expect(main.getByRole("status", { name: "Загрузка профиля" })).toBeVisible();
        await expect(main.locator(".profile-primary-action")).toHaveCount(0);
        release!(); gate = undefined;
        await expect(main.getByRole("heading", { name: new RegExp(profile.name) })).toBeVisible({ timeout: 10000 });
        await expect(main.locator(".profile-primary-action").first()).toBeVisible();
        await expect(main.locator(".slot-day-hit")).toBeVisible();
        if (kind === "artists") await expect(main.locator(".slot-btn[aria-pressed='true']")).toHaveCount(1);
        const back = new URL(await main.locator(".profile-back").getAttribute("href") || "", baseURL);
        expect(back.searchParams.get("date")).toBe(day);
        expect(back.searchParams.get("city")).toBe("Москва");
        expect(back.searchParams.has("slot")).toBe(false);
        expect(new URL(page.url()).searchParams.get("slot")).toBe(future.id);
        expect(reads - before).toBe(2);
        await page.screenshot({ path: info.outputPath(`${failure}-recovered.png`) });
      }
      mode = "403";
      await page.goto(pagePath);
      await expect.soft(main.getByRole("alert")).toContainText("Профиль недоступен", { timeout: 3000 });
      expect.soft(await main.getByText(kind === "artists" ? "Не найден" : "Не найдена", { exact: true }).count()).toBe(0);
      await expect(retry).toHaveCount(0);
      await expect(main.locator(".profile-primary-action")).toHaveCount(0);

      // This ID is genuinely absent from the isolated catalogue; no mocked success.
      await page.goto(`/${kind}/00000000-0000-4000-8000-000000000000`);
      await expect(main.getByText(kind === "artists" ? "Не найден" : "Не найдена", { exact: true })).toBeVisible();
      await expect(retry).toHaveCount(0);
      await expect(main.locator(".profile-primary-action")).toHaveCount(0);
      expect(headers.every(h => h.authorization === undefined && h["x-booker-org"] === undefined)).toBe(true);
      expect(writes).toBe(0);
      expect(pageErrors).toEqual([]);
      console.log(JSON.stringify({ kind, reads, writes, publicReadHeaders: headers.length, pageErrors }));
    } finally { await context.close(); }
  });
}

// Real public endpoint/rights filtering on a disposable DB, with local generic
// SVGs served by the browser interceptor. No actual media upload or publication.
test("public venue gallery respects attested photos and handles a missing image",async({browser,request,baseURL},info)=>{
  test.setTimeout(150_000);
  const api=new URL(API_BASE),web=new URL(baseURL!);
  const dbUrl=process.env.BOOKER_DATABASE_URL||"";
  if(process.env.BOOKER_RUNTIME_ENV!=="test"||process.env.BOOKER_ALLOW_DEMO_SEED!=="1"||!/^sqlite:\/\/\/\/tmp\/[a-zA-Z0-9_./-]+\.sqlite$/.test(dbUrl)||!process.env.BOOKER_UPLOAD_DIR?.startsWith("/tmp/")||!process.env.BOOKER_E2E_TOKEN_CACHE?.startsWith("/tmp/")||process.env.BOOKER_PAYMENT_PROVIDER!=="stub"||process.env.BOOKER_EMAIL_PROVIDER!=="disabled"||process.env.BOOKER_SMS_PROVIDER!=="disabled"||process.env.BOOKER_PUSH_PROVIDER!=="disabled"||api.protocol!=="http:"||web.protocol!=="http:"||api.hostname!=="127.0.0.1"||web.hostname!=="127.0.0.1"||api.port==="8000"||web.port==="3000"||api.origin===web.origin||process.env.BOOKER_CORS_ORIGINS!==web.origin)throw new Error("Gallery proof needs isolated loopback test SQLite and disabled delivery");
  const owner=await login(request,DEMO_ACCOUNTS.venue),verifier=await login(request,DEMO_ACCOUNTS.admin),outsider=await login(request,DEMO_ACCOUNTS.customer);
  const outsiderOrg=(await fetchMe(request,outsider.token)).organizations.find(org=>org.kind==="customer")!;
  const org=await postJson<{id:string}>(request,"/orgs",owner.token,{name:"Fixture Gallery",kind:"venue",city:"Москва",confirm_another_workspace:true});
  const headers={Authorization:`Bearer ${owner.token}`,"X-Booker-Org":org.id};
  const venue=await postJson<{id:string;hall_id:string}>(request,"/venues",owner.token,{organization_id:org.id,name:"Тестовая площадка · галерея",city:"Москва",capacity:80},org.id);
  const path=`/venues/${venue.id}`,imgRoot=`/__e2e-gallery/${venue.id}/`,urls=["cover.svg","broken.svg","third.svg"].map(name=>imgRoot+name),denied=imgRoot+"unattested.svg";
  const starts=new Date(Date.now()+45*86400_000);
  for(const response of [
    await request.post(API_BASE+path+"/tariffs",{headers,data:{title:"Тестовая аренда",honorarium_rub:80000}}),
    await request.post(API_BASE+"/slots",{headers,data:{resource_type:"hall",resource_id:venue.hall_id,starts_at:starts.toISOString(),ends_at:new Date(starts.getTime()+4*3_600_000).toISOString()}}),
    await request.post(API_BASE+"/admin/verifications",{headers:{Authorization:`Bearer ${verifier.token}`},data:{target_type:"venue",target_id:venue.id,approve:true,notes:"Isolated synthetic gallery fixture"}}),
    await request.put(API_BASE+path+"/publication-evidence",{headers,data:{calendar_confirmed_through:new Date(Date.now()+90*86400_000).toISOString()}}),
  ])await expect(response).toBeOK();
  for(const [sort_order,url] of urls.entries())await expect(await request.put(API_BASE+path+"/photos",{headers,data:{photo_url:url,photo_source_url:url,photo_rights_status:"owned",rights_attested:true,sort_order}})).toBeOK();
  // Insert an imported/unattested fixture that a public authoring API correctly
  // refuses, to prove the live listing filter without altering the API.
  const dbPath=dbUrl.slice("sqlite:///".length);
  execFileSync(process.env.BOOKER_E2E_PYTHON||"python3",["-c",`import sqlite3,sys\nwith sqlite3.connect(sys.argv[1]) as db:\n db.execute("INSERT INTO venue_photos (id,venue_id,photo_url,photo_source_url,photo_rights_status,sort_order) VALUES (?,?,?,?,?,?)",(sys.argv[2],sys.argv[3],sys.argv[4],sys.argv[4],"licensed",0))`,dbPath,randomUUID(),venue.id,denied]);
  const privateResponse=await request.get(API_BASE+path,{headers});await expect(privateResponse).toBeOK();
  const privatePayload=await privateResponse.json();expect(privatePayload.photos.some((photo:{url:string})=>photo.url===denied)).toBe(true);
  expect(privatePayload.publication_reason_codes).toEqual(["publication_enabled"]);
  expect((await request.get(API_BASE+path)).status()).toBe(404);
  const publish=await request.put(API_BASE+path+"/publication",{headers,data:{enabled:true,state_version:privatePayload.publication_state_version}});await expect(publish).toBeOK();
  const actorHeaders:Record<string,string>[]=[{},{Authorization:`Bearer ${outsider.token}`,"X-Booker-Org":outsiderOrg.id}];
  for(const headers of actorHeaders){
    const response=await request.get(API_BASE+path,{headers});await expect(response).toBeOK();
    const payload=await response.json();expect(payload.photos.map((p:{url:string})=>p.url)).toEqual(urls);expect(JSON.stringify(payload)).not.toContain(denied);
  }
  const catalog=await request.get(API_BASE+"/catalog/search?city=Москва");await expect(catalog).toBeOK();const artist=(await catalog.json()).items.find((x:{name:string})=>x.name==="DJ Nova");expect(artist).toBeTruthy();
  const artistPath=`/artists/${artist.id}`;const artistResponse=await request.get(API_BASE+artistPath);await expect(artistResponse).toBeOK();const artistCover=(await artistResponse.json()).media_url;expect(artistCover).toMatch(/^\/(?!\/)/);
  const svg=(fill:string)=>`<svg xmlns="http://www.w3.org/2000/svg" width="640" height="400" viewBox="0 0 640 400"><rect width="640" height="400" fill="${fill}"/><rect x="80" y="72" width="480" height="256" fill="#d8cbb9"/><circle cx="320" cy="200" r="60" fill="#79684e"/></svg>`;
  for(const width of [320,390,1440])for(const actor of ["guest","outsider"] as const){
    const context=await browser.newContext({baseURL,viewport:{width,height:width===1440?900:844},reducedMotion:"reduce",serviceWorkers:"block",proxy:{server:"http://127.0.0.1:9",bypass:"127.0.0.1"}});
    try{
      let deniedRequests=0,brokenRequests=0,writes=0,external=0;const publicHeaders:{authorization?:string;"x-booker-org"?:string}[]=[];
      await context.route(url=>url.protocol==="http:"||url.protocol==="https:",async route=>{
        const u=new URL(route.request().url()),method=route.request().method();
        if(u.origin===web.origin){
          if(u.pathname===denied){deniedRequests++;return route.abort();}
          if(u.pathname===urls[1]){brokenRequests++;return route.fulfill({status:404,body:"Synthetic local image unavailable"});}
          if(u.pathname===urls[0]||u.pathname===urls[2])return route.fulfill({status:200,contentType:"image/svg+xml",body:svg(u.pathname===urls[0]?"#a3b193":"#d5b98d")});
          if(u.pathname===artistCover)return route.fulfill({status:404,body:"Synthetic local artist image unavailable"});
          return route.continue();
        }
        if(u.origin===api.origin){
          if(u.pathname==="/analytics/events"&&method==="POST")return route.fulfill({status:204,headers:{"Access-Control-Allow-Origin":web.origin}});
          if(!["GET","OPTIONS"].includes(method)){writes++;return route.abort();}
          if((u.pathname===path||u.pathname===artistPath)&&method==="GET")publicHeaders.push(route.request().headers());
          return route.continue();
        }
        external++;return route.abort();
      });
      const page=await context.newPage();if(actor==="outsider")await injectSession(page,outsider.token,outsiderOrg.id);
      await page.goto(path);await expect(page.getByRole("heading",{name:"Тестовая площадка · галерея"})).toBeVisible();
      const main=page.locator("main.venue-profile-reference"),gallery=main.locator(".venue-photo-gallery");
      await expect(gallery).toBeVisible();await gallery.scrollIntoViewIfNeeded();
      await expect.poll(()=>brokenRequests).toBeGreaterThan(0);
      const cover=main.locator(".bk-profile-cover img");await expect(cover).toHaveAttribute("src",urls[0]);await expect.poll(()=>cover.evaluate(img=>(img as HTMLImageElement).naturalWidth)).toBe(640);
      const third=gallery.locator(`img[src="${urls[2]}"]`);await third.scrollIntoViewIfNeeded();await expect.poll(()=>third.evaluate(img=>(img as HTMLImageElement).naturalWidth)).toBe(640);await expect(third).toHaveAttribute("alt","Тестовая площадка · галерея");
      const missing=gallery.getByRole("img",{name:"Тестовая площадка · галерея: Фотография временно недоступна"});
      await expect(missing).toBeVisible();await expect(gallery.locator(`img[src="${urls[1]}"]`)).toHaveCount(0);
      await expect(gallery.locator("a,button,[tabindex]")).toHaveCount(0);
      const fallbackBox=await missing.boundingBox(),siblingBox=await third.boundingBox();expect(Math.abs(fallbackBox!.width-siblingBox!.width)).toBeLessThanOrEqual(1);expect(Math.abs(fallbackBox!.height-siblingBox!.height)).toBeLessThanOrEqual(1);
      expect(await third.evaluate(img=>getComputedStyle(img).objectFit)).toBe("contain");
      expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBe(width);
      await gallery.scrollIntoViewIfNeeded();await gallery.screenshot({path:info.outputPath(`${width}-${actor}-gallery-detail.png`)});await page.screenshot({path:info.outputPath(`${width}-${actor}-venue-gallery.png`),fullPage:true});
      console.log(JSON.stringify({width,actor,scrollWidth:await page.evaluate(()=>document.documentElement.scrollWidth),brokenRequests,deniedRequests,externalBlocked:external}));
      expect(deniedRequests).toBe(0);expect(writes).toBe(0);
      const cta=main.locator(".public-profile-heading .profile-primary-action");await cta.focus();await page.keyboard.press("Tab");await page.keyboard.press("Shift+Tab");await expect(cta).toBeFocused();
      const focus=await cta.evaluate(el=>{const r=el.getBoundingClientRect();const hit=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2);return{visible:el.matches(":focus-visible"),hit:el===hit||el.contains(hit),outline:getComputedStyle(el).outlineStyle};});expect(focus.visible).toBe(true);expect(focus.hit).toBe(true);expect(focus.outline).not.toBe("none");
      expect(publicHeaders.every(h=>h.authorization===undefined&&h["x-booker-org"]===undefined)).toBe(true);
      await page.goto(artistPath);const artistMain=page.locator("main.artist-profile-reference");await expect(artistMain.getByRole("heading",{name:"DJ Nova",level:1})).toBeVisible();await expect(artistMain.locator(".bk-profile-cover").getByText("Фотография пока не добавлена")).toBeVisible();
      await page.screenshot({path:info.outputPath(`${width}-${actor}-artist-cover-fallback.png`)});
      expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBe(width);expect(writes).toBe(0);
    }finally{await context.close();}
  }
});
