import { expect, test } from "@playwright/test";
import { API_BASE, DEMO_ACCOUNTS, fetchMe, getJson, login, postJson } from "./helpers";

for (const kind of ["artist", "venue"] as const) {
  test(`${kind} promo share prioritizes controls and preserves exact links and failure recovery`, async ({ browser, baseURL }, info) => {
    test.setTimeout(90_000);
    expect(new URL(API_BASE).hostname).toBe("127.0.0.1");
    expect(new URL(baseURL!).hostname).toBe("127.0.0.1");
    expect(process.env.BOOKER_RUNTIME_ENV).toBe("test");
    const id = `promo-${kind}-fixture`, name = kind === "artist" ? "DJ Nova" : "Клуб Сигнал";
    const profilePath = `/${kind === "artist" ? "artists" : "venues"}/${id}`;
    const path = profilePath + "/share?hall=fixture-hall&tariff=fixture-tariff";
    for (const [width, height] of [[320, 568], [390, 844], [430, 932], [1440, 900]] as const) {
      const context = await browser.newContext({ baseURL, viewport: { width, height }, serviceWorkers: "block",
        proxy: { server: "http://127.0.0.1:9", bypass: "127.0.0.1" } });
      try {
        let qrFailed = width===390 || width===1440, profileFailed = false, writes = 0, profileReads = 0;
        const qrUrls: string[] = [];
        const preview = { name, city: "Москва", verified: true, capacity: 120, media_url: null,
          facts: kind === "artist" ? { note: "Условия и детали события согласуются в заявке.", deals: 3 } : { note: "Детали и доступность уточняются в заявке." } };
        await context.addInitScript(() => {
          const state = { text: "", fail: false };
          (window as typeof window & { syntheticClipboard: typeof state }).syntheticClipboard = state;
          Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async (text: string) => {
            if (state.fail) throw new Error("synthetic clipboard unavailable");
            state.text = text;
          } } });
        });
        await context.route(url => url.protocol === "http:" || url.protocol === "https:", route => {
          const url = new URL(route.request().url());
          if (url.hostname === "api.qrserver.com") {
            qrUrls.push(url.searchParams.get("data") || "");
            return qrFailed ? route.fulfill({ status: 503, body: "Synthetic unavailable image", headers: { "Cache-Control": "no-store" } }) : route.fulfill({ headers: { "Cache-Control": "no-store" }, contentType: "image/svg+xml", body: '<svg xmlns="http://www.w3.org/2000/svg" width="260" height="260"><rect width="260" height="260" fill="white"/><path d="M16 16h70v70H16z M174 16h70v70h-70z M16 174h70v70H16z M116 116h30v30h-30z" fill="black"/></svg>' });
          }
          if (url.origin === new URL(API_BASE).origin) {
            if (route.request().method() === "OPTIONS") return route.fulfill({ status: 204, headers: { "Access-Control-Allow-Origin": new URL(baseURL!).origin, "Access-Control-Allow-Headers": "content-type", "Access-Control-Allow-Methods": "GET,POST,OPTIONS" } });
            if (url.pathname === "/promo/events") return route.fulfill({ status: 200, json: {}, headers: { "Access-Control-Allow-Origin": new URL(baseURL!).origin } });
            if (route.request().method() !== "GET") { writes++; return route.abort(); }
            if (url.pathname === profilePath) {
              profileReads++;
              return route.fulfill({ status: profileFailed ? 503 : 200, json: profileFailed ? { detail:"Synthetic failure" } : preview, headers: { "Access-Control-Allow-Origin": new URL(baseURL!).origin } });
            }
            return route.fulfill({status: 404, json: {},headers:{"Access-Control-Allow-Origin":new URL(baseURL!).origin}});
          }
          return url.origin === new URL(baseURL!).origin ? route.continue() : route.abort();
        });
        const page = await context.newPage();
        const errors: string[] = []; page.on("pageerror", e => errors.push(e.message));
        await page.goto(path);
        const main = page.locator("main.promo-reference"), card = main.getByRole("region", {name:"Карточка для отправки"});
        const modes = main.getByRole("group", {name:"Способ отправки"});
        const input = main.getByLabel("Ссылка на профиль");
        const qr = card.getByRole("img", { name: "QR-код публичного профиля" });
        await expect(card.getByRole("heading", {name})).toBeVisible();
        expect(await card.getByText("Время ответа").count()).toBe(0);
        const expectedUrl = (medium: string) => `https://bukergo.ru${profilePath}?${new URLSearchParams({utm_source:"booker_share",utm_medium:medium,utm_campaign:`${kind}_profile`,hall:"fixture-hall",tariff:"fixture-tariff"}).toString()}`;
        if(qrFailed){
          await expect(card.getByText("QR-код не загрузился. Воспользуйтесь ссылкой.")).toBeVisible();
          expect(qrUrls).toContain(expectedUrl("qr"));
          expect.soft(await card.getByText("Откройте камеру телефона и наведите на код").count(),"no scan instruction without QR").toBe(0);
          await expect(input).toHaveValue(expectedUrl("qr"));
          await expect(card.getByRole("link",{name:"Открыть профиль"})).toHaveAttribute("href",profilePath);
          await card.getByRole("button",{name:"Скопировать ссылку"}).click();
          expect(await page.evaluate(()=>(window as typeof window & {syntheticClipboard:{text:string}}).syntheticClipboard.text)).toBe(expectedUrl("qr"));
          await page.screenshot({path:info.outputPath(`${width}-qr-error.png`),fullPage:true});
          qrFailed=false;
          await modes.getByRole("button",{name:"Ссылка",exact:true}).click();
          await modes.getByRole("button",{name:"QR-код"}).click();
        }
        await expect(qr).toBeVisible(); await expect.poll(() => qr.evaluate((e: HTMLImageElement) => e.naturalWidth)).toBeGreaterThan(0);
        await expect(card.getByText("Откройте камеру телефона и наведите на код")).toBeVisible();
        await page.waitForTimeout(450);
        const measure = await page.evaluate(() => {
          const rect=(s:string)=>{const r=document.querySelector(s)!.getBoundingClientRect();return {x:r.x,y:r.y,w:r.width,h:r.height,bottom:r.bottom};};
          return { width:document.documentElement.scrollWidth, viewport:innerWidth, height:innerHeight, card:rect(".promo-card"), title:rect(".promo-intro h1"), intro:rect(".promo-intro > p"), benefits:rect(".promo-benefits"), modes:rect(".promo-mediums"), header:rect("header.top"), bottomNav:document.querySelector(".bottom-nav")?.getBoundingClientRect().top ?? innerHeight };
        });
        console.log(JSON.stringify({kind,width,stage:"ready",measure}));
        expect.soft(measure.width).toBe(width);
        expect.soft(measure.title.y).toBeLessThan(measure.card.bottom);
        if (width < 760) {
          expect.soft(measure.benefits.y, "benefits below share card").toBeGreaterThanOrEqual(measure.card.bottom - 1);
          expect.soft(measure.modes.bottom, "mode buttons accessible in first mobile viewport").toBeLessThanOrEqual(measure.bottomNav + 1);
          await page.evaluate(() => {
            const modes=document.querySelector(".promo-mediums")!;
            window.scrollTo({top:modes.getBoundingClientRect().top+scrollY-24,behavior:"instant"});
          });
          await page.waitForTimeout(150);
          const overlap = await page.evaluate(() => {
            const modes=document.querySelector(".promo-mediums")!;
            const h=document.querySelector("header.top")!.getBoundingClientRect(),m=modes.getBoundingClientRect();
            return {overlap:Math.min(h.bottom,m.bottom)>Math.max(h.top,m.top,0),headerPosition:getComputedStyle(document.querySelector("header.top")!).position,background:getComputedStyle(document.querySelector("header.top")!).backgroundColor};
          });
          console.log(JSON.stringify({kind,width,stage:"scroll",overlap}));
          expect.soft(overlap.overlap, "transparent header must not overlay modes").toBe(false);
          expect.soft(overlap.background).toBe("rgba(0, 0, 0, 0)");
          await page.evaluate(()=>window.scrollTo(0,0));
        } else {
          expect.soft(measure.title.x).toBeLessThan(measure.card.x);
          expect.soft(Math.abs(measure.card.y - measure.title.y)).toBeLessThan(2);
          expect.soft(Math.abs(measure.benefits.y - measure.intro.bottom - 38), "desktop benefits preserve original spacing").toBeLessThan(2);
        }
        if (kind === "artist") {
          expect.soft(await card.innerText()).toContain("Сделок на платформе");
          expect.soft(await card.innerText()).not.toContain("Завершённых сделок");
        }
        await page.screenshot({path:info.outputPath(`${width}-ready.png`),fullPage:true});
        for (const [medium,label] of [["qr","QR-код"],["link","Ссылка"],["social","Соцсети"]] as const) {
          await modes.getByRole("button", {name:label,exact:true}).click();
          await expect(modes.getByRole("button", {name:label,exact:true})).toHaveAttribute("aria-pressed","true");
          await expect(modes.locator("button[aria-pressed=true]")).toHaveCount(1);
          await expect(input).toHaveValue(expectedUrl(medium));
          const styles=await modes.locator("button").evaluateAll(buttons=>{
            const luminance=(str:string)=>{const a=str.match(/\d+(?:\.\d+)?/g)!.slice(0,3).map(Number).map(c=>{const v=c/255;return v<=.04045?v/12.92:((v+.055)/1.055)**2.4});return a[0]*.2126+a[1]*.7152+a[2]*.0722};
            return buttons.map(b=>{const s=getComputedStyle(b),a=luminance(s.color),bg=luminance(s.backgroundColor);return {pressed:b.getAttribute("aria-pressed"),bg:s.backgroundColor,color:s.color,transition:s.transitionDuration,contrast:(Math.max(a,bg)+.05)/(Math.min(a,bg)+.05)}});
          });
          console.log(JSON.stringify({kind,width,stage:medium,styles}));
          const selected=styles.find(s=>s.pressed==="true")!;
          expect.soft(styles.filter(s=>s.pressed==="false").every(s=>s.bg!==selected.bg||s.color!==selected.color),"selected mode visibly distinct").toBe(true);
          expect.soft(styles.every(s=>s.contrast>=4.5),"mode text contrast").toBe(true);
          if(medium==="qr") expect(qrUrls).toContain(expectedUrl("qr"));
          else await expect(qr).toHaveCount(0);
          if(width===390 || width===1440){
            await card.getByRole("button",{name:"Скопировать ссылку"}).click();
            await expect(card.getByRole("button",{name:"Ссылка скопирована"})).toBeVisible();
            expect(await page.evaluate(()=>(window as typeof window & {syntheticClipboard:{text:string}}).syntheticClipboard.text)).toBe(expectedUrl(medium));
          }
        }
        if(width===390) await modes.getByRole("button",{name:"QR-код"}).click();
        if(width===390){
          await page.evaluate(()=>(window as typeof window & {syntheticClipboard:{fail:boolean}}).syntheticClipboard.fail=true);
          await card.getByRole("button",{name:"Скопировать ссылку"}).click();
          await expect(card.getByText(/Выделили ссылку/)).toBeVisible();
          expect(await input.evaluate((e:HTMLInputElement)=>e.selectionEnd===e.value.length&&e.selectionStart===0)).toBe(true);
          profileFailed=true;await page.reload();
          await expect(card.getByRole("alert")).toContainText("Не удалось загрузить профиль");
          const before=profileReads;profileFailed=false;await card.getByRole("button",{name:"Повторить загрузку"}).click();
          await expect(card.getByRole("heading",{name})).toBeVisible();
          expect(profileReads-before).toBe(1);
          await expect(input).toHaveValue(expectedUrl("qr"));
        }
        expect(errors).toEqual([]);expect(writes).toBe(0);
      } finally { await context.close(); }
    }
  });
}

test("promo share tools wait for actual public availability and never offer a private draft URL", async ({ browser, request, baseURL }, info) => {
  test.setTimeout(90_000);
  expect(process.env.BOOKER_RUNTIME_ENV).toBe("test");
  expect(process.env.BOOKER_DATABASE_URL).toMatch(/^sqlite:\/\/\/\/tmp\//);
  expect(new URL(API_BASE).hostname).toBe("127.0.0.1");
  expect(new URL(baseURL!).hostname).toBe("127.0.0.1");
  const owner = await login(request, DEMO_ACCOUNTS.artist);
  const candidates = (await fetchMe(request, owner.token)).organizations.filter(o => o.kind === "artist" && o.role === "owner");
  const targets = await Promise.all(candidates.map(async org => ({
    org, items: (await getJson<{ items: { resource_id: string; label: string }[] }>(request, `/organizations/${org.id}/calendar-targets`, owner.token, org.id)).items,
  })));
  const matches = targets.flatMap(({ org, items }) => items.filter(item => item.label === "DJ Nova").map(published => ({ org, published })));
  expect(matches).toHaveLength(1);
  const { org, published } = matches[0];
  const publicPath = `/artists/${published.resource_id}`;
  const draft = await postJson<{id:string}>(request, "/artists", owner.token, { organization_id: org.id, name: "E2E непубличный профиль", category: "dj" }, org.id);
  const draftPath = `/artists/${draft.id}`;
  expect((await request.get(API_BASE + publicPath)).status()).toBe(200);
  expect((await request.get(API_BASE + draftPath)).status()).toBe(404);
  expect((await getJson<{ publication_eligible: boolean }>(request, draftPath, owner.token, org.id)).publication_eligible).toBe(false);
  const query = "?hall=synthetic-hall&tariff=synthetic-tariff";
  for (const viewport of [{width:390,height:844},{width:1440,height:900}]) {
    const context = await browser.newContext({ baseURL, viewport, reducedMotion:"reduce", serviceWorkers:"block", proxy:{server:"http://127.0.0.1:9",bypass:"127.0.0.1"} });
    let mode: "actual" | "pending" | "503" | "403" = "actual";
    let release!:()=>void, started!:()=>void;
    const hold = new Promise<void>(r=>{release=r});
    const seen = new Promise<void>(r=>{started=r});
    const qrUrls: string[] = [], errors: string[] = []; let writes = 0;
    try {
      await context.route(u => u.protocol === "http:" || u.protocol === "https:", async route => {
        const req=route.request(),u=new URL(req.url());
        if (u.hostname === "api.qrserver.com") {
          qrUrls.push(u.searchParams.get("data") || "");
          // A deterministic failure fixture, never contact the external QR provider.
          return route.fulfill({status:503,body:"synthetic unavailable image",headers:{"Cache-Control":"no-store"}});
        }
        if (u.origin===new URL(baseURL!).origin) return route.continue();
        if (u.origin!==new URL(API_BASE).origin) return route.abort();
        if (u.pathname==="/promo/events" && req.method()==="POST") return route.fulfill({status:204,headers:{"access-control-allow-origin":new URL(baseURL!).origin}});
        if (!["GET","OPTIONS"].includes(req.method())) { writes++;return route.abort(); }
        if (u.pathname===publicPath && req.method()==="GET") {
          expect(req.headers()["authorization"]).toBeUndefined();
          expect(req.headers()["x-booker-org"]).toBeUndefined();
          if(mode==="pending"){started();await hold;return route.continue();}
          if(mode==="503"||mode==="403")return route.fulfill({status:Number(mode),json:{detail:"Synthetic public read failure"},headers:{"access-control-allow-origin":new URL(baseURL!).origin}});
        }
        if (u.pathname===draftPath&&req.method()==="GET") {
          expect(req.headers()["authorization"]).toBeUndefined();
          expect(req.headers()["x-booker-org"]).toBeUndefined();
        }
        return route.continue();
      });
      const page=await context.newPage();page.on("pageerror",e=>errors.push(e.message));
      const main=page.locator("main.promo-reference");
      const card=main.getByRole("region",{name:"Карточка для отправки"});
      const absent=async()=>{
        await expect.soft(main.getByRole("group",{name:"Способ отправки"})).toHaveCount(0,{timeout:800});
        await expect.soft(main.getByLabel("Ссылка на профиль")).toHaveCount(0,{timeout:800});
        await expect.soft(main.getByRole("button",{name:"Скопировать ссылку"})).toHaveCount(0,{timeout:800});
        await expect.soft(main.getByRole("img",{name:"QR-код публичного профиля"})).toHaveCount(0,{timeout:800});
        await expect.soft(main.getByText("Открывается у всех",{exact:true})).toHaveCount(0,{timeout:800});
      };
      await page.goto(draftPath+"/share"+query);
      await expect(card.getByRole("alert")).toContainText("Профиль не найден или больше не опубликован.");
      await absent();
      expect.soft(qrUrls).toHaveLength(0);
      await page.screenshot({path:info.outputPath(`${viewport.width}-actual-draft-404.png`),fullPage:true});
      qrUrls.length=0;
      mode="pending";
      await page.goto(publicPath+"/share"+query,{waitUntil:"domcontentloaded"});
      await seen;await expect(card.getByRole("status").filter({hasText:"Загружаем профиль"})).toBeVisible();
      await absent();expect.soft(qrUrls).toHaveLength(0);
      await page.screenshot({path:info.outputPath(`${viewport.width}-pending.png`),fullPage:true});
      mode="actual";release();
      await expect(card.getByRole("heading",{name:published.label})).toBeVisible();
      await expect(card.getByText("QR-код не загрузился. Воспользуйтесь ссылкой.")).toBeVisible();
      const url=`https://bukergo.ru${publicPath}?${new URLSearchParams({utm_source:"booker_share",utm_medium:"qr",utm_campaign:"artist_profile",hall:"synthetic-hall",tariff:"synthetic-tariff"})}`;
      await expect(main.getByLabel("Ссылка на профиль")).toHaveValue(url);
      expect(qrUrls).toContain(url);
      for(const fault of ["403","503"] as const){
        qrUrls.length=0;mode=fault;await page.reload();
        await expect(card.getByRole("alert")).toBeVisible();await absent();expect.soft(qrUrls).toHaveLength(0);
        await page.screenshot({path:info.outputPath(`${viewport.width}-error-${fault}.png`),fullPage:true});
        mode="actual";await card.getByRole("button",{name:"Повторить загрузку"}).click();
        await expect(card.getByRole("heading",{name:published.label})).toBeVisible();
        await expect(main.getByLabel("Ссылка на профиль")).toHaveValue(url);
        await expect(card.getByText("QR-код не загрузился. Воспользуйтесь ссылкой.")).toBeVisible();
      }
      expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBe(viewport.width);
      expect(writes).toBe(0);expect.soft(errors).toEqual([]);
      await page.screenshot({path:info.outputPath(`${viewport.width}-recovered.png`),fullPage:true});
    }finally{release();await context.close();}
  }
  expect((await request.get(API_BASE + draftPath)).status()).toBe(404);
  expect((await request.get(API_BASE + publicPath)).status()).toBe(200);
});
