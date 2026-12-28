import { expect, test } from "@playwright/test";
import { API_BASE, injectSession, seedRequestAwaitingOffer, postJson, register } from "./helpers";

test("performer requests header leaves scrolled headings and offer controls readable on mobile", async ({ browser, request, baseURL }, info) => {
  test.setTimeout(180_000);
  const api = new URL(API_BASE), web = new URL(baseURL!);
  const isolated = (url: URL, port: string) => url.protocol === "http:" && url.hostname === "127.0.0.1" && !!url.port && url.port !== port;
  if (process.env.BOOKER_RUNTIME_ENV !== "test" || process.env.BOOKER_ALLOW_DEMO_SEED !== "1" ||
      !process.env.BOOKER_DATABASE_URL?.startsWith("sqlite:////tmp/") ||
      !process.env.BOOKER_UPLOAD_DIR?.startsWith("/tmp/") || !process.env.BOOKER_E2E_TOKEN_CACHE?.startsWith("/tmp/") ||
      process.env.BOOKER_PAYMENT_PROVIDER !== "stub" || process.env.BOOKER_EMAIL_PROVIDER !== "disabled" ||
      (process.env.BOOKER_SMS_PROVIDER || "disabled") !== "disabled" || (process.env.BOOKER_PUSH_PROVIDER || "disabled") !== "disabled" ||
      !isolated(api,"8000") || !isolated(web,"3000") || api.origin === web.origin || process.env.BOOKER_CORS_ORIGINS !== web.origin)
    throw new Error("Request header fixture requires isolated loopback test SQLite and disabled delivery");
  const seed = await seedRequestAwaitingOffer(request);
  for (const viewport of [{width:390,height:844}, {width:320,height:568}, {width:720,height:450}, {width:1440,height:900}]) {
    const context = await browser.newContext({baseURL, viewport, reducedMotion:"reduce"});
    try {
      const page = await context.newPage();
      let mutations = 0;
      await page.route("**/*", route => {
        const url = new URL(route.request().url());
        if (!["127.0.0.1", "localhost"].includes(url.hostname) && url.protocol !== "data:") return route.abort();
        if (!["GET","OPTIONS"].includes(route.request().method()) && /^\/(events|bookings|requests|slots)(\/|$)/.test(url.pathname)) {
          mutations++;
          return route.abort();
        }
        return route.continue();
      });
      await injectSession(page,seed.ownerToken,seed.artistOrgId);
      await page.goto("/cabinet/performer/requests");
      const main = page.locator('main[data-cabinet="performer"][data-cabinet-section="requests"]');
      const detail = main.getByTestId("performer-requests-inbox");
      const heading = detail.getByRole("heading",{name:seed.eventTitle});
      const selected = main.getByRole("list",{name:"Выбор заявки"}).getByRole("button",{name:new RegExp(seed.eventTitle)});
      await selected.click();
      await expect(heading).toBeVisible({timeout:20000});
      await page.evaluate(() => document.fonts.ready);
      await expect(selected).toHaveAttribute("aria-pressed","true");
      const mobile = viewport.width <= 767;
      // Place real first heading text beneath the transparent header's former band.
      await heading.evaluate(el => window.scrollTo({top:scrollY+el.getBoundingClientRect().top-24,behavior:"instant"}));
      const geometry = await heading.evaluate(el => {
        const header = document.querySelector("header.top")!;
        const rr = document.createRange(); rr.selectNodeContents(el);
        const first = [...rr.getClientRects()].find(r => r.width > 0 && r.height > 0)!;
        const x=first.left+Math.min(8,first.width/2), y=first.top+first.height/2;
        const hit=document.elementFromPoint(x,y);
        return {position:getComputedStyle(header).position,headerBottom:header.getBoundingClientRect().bottom,
          textTop:first.top,x,y,scrollY,scrollWidth:document.documentElement.scrollWidth,
          headingHit:hit===el||el.contains(hit),headerHit:header.contains(hit),hit:hit?.className};
      });
      console.log(JSON.stringify({viewport,geometry}));
      await page.screenshot({path:info.outputPath(`heading-${viewport.width}.png`)});
      expect.soft(geometry.scrollWidth).toBe(viewport.width);
      if (mobile) {
        expect.soft(geometry.scrollY).toBeGreaterThan(0);
        expect.soft(geometry.headerBottom).toBeLessThanOrEqual(0);
        expect.soft(geometry.position).toBe("relative");
        expect.soft(geometry.y).toBeGreaterThan(0);
        expect.soft(geometry.y).toBeLessThan(64);
        expect.soft(geometry.headingHit).toBe(true);
        expect.soft(geometry.headerHit).toBe(false);
        await expect(page.getByRole("navigation",{name:"Мобильная навигация"}).locator("a.on")).toHaveText("Заявки");
      } else {
        expect.soft(geometry.position).toBe("sticky");
      }

      const amount=detail.getByRole("spinbutton",{name:/Сумма вашего предложения/});
      const submit=detail.getByRole("button",{name:"Создать предложение"});
      await amount.evaluate(el=>el.scrollIntoView({block:"center",behavior:"instant"}));
      await amount.click();
      await amount.fill("43210");
      await expect(amount).toBeFocused();
      await expect(amount).toHaveValue("43210");
      await expect(submit).toBeEnabled();
      await page.keyboard.press("Tab");
      await expect(submit).toBeFocused();
      await submit.evaluate(el=>el.scrollIntoView({block:"center",behavior:"instant"}));
      await submit.click({trial:true});
      await page.screenshot({path:info.outputPath(`offer-${viewport.width}.png`)});
      expect(mutations).toBe(0);
    } finally {
      await context.close();
    }
  }
});

test("offer amount validation, denied and transient responses preserve draft; request read recovers", async ({ browser, request, baseURL }, info) => {
  test.setTimeout(120_000);
  expect(process.env.BOOKER_RUNTIME_ENV).toBe("test");
  expect(process.env.BOOKER_DATABASE_URL).toMatch(/^sqlite:\/\/\/\/tmp\//);
  expect(process.env.BOOKER_EMAIL_PROVIDER).toBe("disabled");
  expect(process.env.BOOKER_PAYMENT_PROVIDER).toBe("stub");
  const api = new URL(API_BASE), web = new URL(baseURL!);
  expect(api.hostname).toBe("127.0.0.1");
  expect(web.hostname).toBe("127.0.0.1");
  const seed = await seedRequestAwaitingOffer(request);
  const viewer = await register(request, `request-review-${Date.now()}@booker.test`, "Вьюер");
  await postJson(request,`/orgs/${seed.artistOrgId}/members`, seed.ownerToken, {user_id:viewer.user_id,role:"viewer"}, seed.artistOrgId);
  for(const [role,width] of [["owner",320],["owner",390],["viewer",1440]] as const) {
    const context=await browser.newContext({baseURL,viewport:{width,height:width===1440?900:844},reducedMotion:"reduce",serviceWorkers:"block",proxy:{server:"http://127.0.0.1:9",bypass:"127.0.0.1"}});
    try {
      const page=await context.newPage();
      let failRead=false,offerStatus=403;
      const posts:unknown[]=[];
      const unexpected:string[]=[];
      await page.route(url=>["http:","https:"].includes(url.protocol),async route=>{
        const req=route.request(), url=new URL(req.url());
        if(url.origin!==api.origin&&url.origin!==web.origin)return route.abort();
        if(url.origin===api.origin&&url.pathname===`/requests/${seed.requestId}/offers`&&req.method()==="POST"){
          posts.push(req.postDataJSON());return route.fulfill({status:offerStatus,json:{detail:"synthetic hidden error"},headers:{"Access-Control-Allow-Origin":web.origin}});
        }
        if(url.origin===api.origin&&url.pathname==="/requests"&&req.method()==="GET"&&failRead)return route.fulfill({status:503,json:{detail:"synthetic read failure"},headers:{"Access-Control-Allow-Origin":web.origin}});
        if(!["GET","OPTIONS"].includes(req.method())) {
          if(url.origin===api.origin&&url.pathname!=="/analytics/events")unexpected.push(req.method()+" "+url.pathname);
          return route.abort();
        }
        return route.continue();
      });
      await injectSession(page,role==="owner"?seed.ownerToken:viewer.token,seed.artistOrgId);
      await page.goto("/cabinet/performer/requests");
      const inbox=page.getByTestId("performer-requests-inbox");
      const selected=page.getByRole("list",{name:"Выбор заявки"}).getByRole("button",{name:new RegExp(seed.eventTitle)});
      await selected.click();
      await expect(inbox.getByRole("heading",{name:seed.eventTitle})).toBeVisible();
      const amount=inbox.getByRole("spinbutton",{name:/Сумма вашего предложения/});
      const send=inbox.getByRole("button",{name:"Создать предложение"});
      if(role==="viewer"){
        await expect(amount).toHaveCount(0);await expect(send).toHaveCount(0);
        await expect(inbox.getByText("Предложения отправляет менеджер. Вам доступен просмотр заявки.")).toBeVisible();
        await page.screenshot({path:info.outputPath("viewer-1440-real-request.png"),fullPage:true});
      }else{
        await amount.fill("0");await expect(send).toBeDisabled();
        await amount.fill("1.5");
        console.log(JSON.stringify({width,fractionalEnabled:await send.isEnabled(),stepMismatch:await amount.evaluate((el:HTMLInputElement)=>el.validity.stepMismatch)}));
        await page.screenshot({path:info.outputPath(`owner-${width}-fractional-state.png`),fullPage:true});
        await expect(send).toBeDisabled();
        await expect(amount).toHaveAttribute("aria-invalid","true");
        await expect(inbox.getByText("Введите целую сумму больше нуля.")).toBeVisible();
        await page.screenshot({path:info.outputPath(`owner-${width}-invalid.png`),fullPage:true});
        await amount.fill("43210");
        await expect(send).toBeEnabled();
        await expect(amount).not.toHaveAttribute("aria-invalid","true");
        await amount.focus();await page.keyboard.press("Tab");await expect(send).toBeFocused();
        await page.keyboard.press("Enter");
        await expect(inbox.getByRole("alert")).toHaveText("Не удалось создать предложение. Попробуйте ещё раз.");
        await expect(amount).toHaveValue("43210");await expect(send).toBeEnabled();
        expect(posts).toHaveLength(1);
        await page.screenshot({path:info.outputPath(`owner-${width}-mock403.png`),fullPage:true});
        offerStatus=503;
        await send.click();
        await expect.poll(()=>posts.length).toBe(2);
        await expect(inbox.getByRole("alert")).toBeVisible();await expect(amount).toHaveValue("43210");
        expect(posts[0]).toEqual(posts[1]);
        expect(posts[0]).toMatchObject({honorarium_rub:43210});
        await page.screenshot({path:info.outputPath(`owner-${width}-mock503.png`),fullPage:true});
        expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBe(width);
      }
      failRead=true;
      await page.reload();
      await expect(page.getByRole("alert")).toBeVisible();
      await expect(inbox).toHaveCount(0);
      await page.screenshot({path:info.outputPath(`${role}-${width}-mock-read-error.png`),fullPage:true});
      failRead=false;
      await page.reload();
      await selected.click();
      await expect(inbox.getByRole("heading",{name:seed.eventTitle})).toBeVisible();
      await page.screenshot({path:info.outputPath(`${role}-${width}-recovered-real.png`),fullPage:true});
      expect(unexpected).toEqual([]);
      expect(posts).toHaveLength(role==="owner"?2:0);
    }finally{await context.close();}
  }
});
