import {expect,test} from "@playwright/test";
import {API_BASE,getJson,injectSession,postJson,seedNegotiation} from "./helpers";
import {formatWhen,money} from "../lib/format";

type Room={booking_id:string;role:string;status:string;event_title:string;quote:{quote_id:string;total_rub:number;customer_ack:boolean;supplier_ack:boolean};hold:{status:string;expires_at:string}|null;contract:unknown;payment:unknown;messages:unknown[]};
const projection=(room:Room)=>({booking_id:room.booking_id,status:room.status,quote:room.quote,hold:room.hold,contract:room.contract,payment:room.payment,messages:room.messages});

test("Deal Room read failure and recovery, actual held customer and supplier",async({browser,request,baseURL},info)=>{
  test.setTimeout(180_000);
  expect(process.env.BOOKER_RUNTIME_ENV).toBe("test");
  expect(process.env.BOOKER_DATABASE_URL).toMatch(/^sqlite:\/\/\/\/tmp\//);
  expect(process.env.BOOKER_PAYMENT_PROVIDER).toBe("stub");
  expect(process.env.BOOKER_EMAIL_PROVIDER).toBe("disabled");
  const api=new URL(API_BASE),web=new URL(baseURL!);
  expect([api.hostname,web.hostname]).toEqual(["127.0.0.1","127.0.0.1"]);
  const start=new Date(Date.now()+45*86400000);
  const seed=await seedNegotiation(request,{slotStartsAt:start.toISOString(),slotEndsAt:new Date(start.getTime()+4*3600000).toISOString()});
  await postJson(request,`/offers/${seed.offerId}/ack`,seed.owner.token,{side:"supplier",quote_id:seed.quoteId},seed.owner.orgId);
  await postJson(request,`/offers/${seed.offerId}/ack`,seed.customer.token,{side:"customer",quote_id:seed.quoteId},seed.customer.orgId);
  await postJson(request,`/bookings/${seed.bookingId}/hold`,seed.customer.token,{},seed.customer.orgId);
  const path=`/deal-room/${seed.bookingId}`,url=`/deals/${seed.bookingId}`;
  for(const party of [{role:"customer",token:seed.customer.token,orgId:seed.customer.orgId},{role:"supplier",token:seed.owner.token,orgId:seed.owner.orgId}]){
    const before=await getJson<Room>(request,path,party.token,party.orgId);
    expect(before.status).toBe("DateHeld");expect(before.role).toBe(party.role);expect(before.hold?.status).toBe("active");expect(before.contract).toBeNull();expect(before.payment).toBeNull();
    for(const width of [320,390,1440]){
      const context=await browser.newContext({baseURL,viewport:{width,height:width===1440?900:844},serviceWorkers:"block",reducedMotion:"reduce",proxy:{server:"http://127.0.0.1:9",bypass:"127.0.0.1"}});
      try{
        let responseMode=503,failed=0,actualReads=0;const writes:string[]=[];
        await context.route(/^https?:\/\//,route=>{
          const req=route.request(),u=new URL(req.url());
          if(![web.origin,api.origin].includes(u.origin))return route.abort();
          if(u.origin===api.origin&&!["GET","OPTIONS","HEAD"].includes(req.method())){if(u.pathname!=="/analytics/events")writes.push(`${req.method()} ${u.pathname}`);return route.abort();}
          if(u.origin===api.origin&&u.pathname===path&&req.method()==="GET"){
            if(responseMode){failed++;return route.fulfill({status:responseMode,headers:{"Access-Control-Allow-Origin":web.origin},json:{detail:"injected read failure"}});}
            actualReads++;
          }
          return route.continue();
        });
        const page=await context.newPage();await injectSession(page,party.token,party.orgId);await page.goto(url);
        await expect(page.getByRole("heading",{name:"Deal Room",exact:true})).toBeVisible();
        await expect(page.locator("main [role=alert]")).toContainText("Сервис временно недоступен");
        const save=async(name:string)=>{expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBe(width);await page.screenshot({path:info.outputPath(`${party.role}-${width}-${name}.png`),fullPage:true});};
        await save("injected503");
        const retry=page.getByRole("button",{name:"Повторить загрузку сделки"});await expect(retry).toBeVisible();
        await page.evaluate(()=>document.documentElement.dataset.retryProof="same-document");
        if(width===390){
          await retry.click();await expect.poll(()=>failed).toBe(2);await expect(retry).toBeEnabled();await expect(page.locator("main [role=alert]")).toContainText("Сервис временно недоступен");
        }
        responseMode=0;const recovered=page.waitForResponse(r=>r.url()===`${API_BASE}${path}`&&r.request().method()==="GET");
        if(width===390) await retry.evaluate(el=>{(el as HTMLButtonElement).click();(el as HTMLButtonElement).click();});
        else {await retry.focus();await page.keyboard.press("Enter");}
        expect((await recovered).status()).toBe(200);
        const main=page.locator("main.deal-reference-page");await expect(main.getByRole("heading",{name:before.event_title,exact:true})).toBeVisible();
        await expect(page).toHaveTitle("Deal Room · Букер");
        await expect(main.locator(".deal-head-meta")).toContainText(party.role==="customer"?"заказчик":"исполнитель");
        await expect(main.getByRole("group",{name:"Текущее предложение"}).getByText(money(before.quote.total_rub),{exact:true})).toBeVisible();
        await expect(main.getByRole("list",{name:"Этапы сделки"}).locator('[aria-current="step"]')).toContainText("Дата удерживается");
        await expect(main.getByRole("group",{name:"Текущее предложение"}).locator("time")).toHaveAttribute("datetime",before.hold!.expires_at);
        await expect(main.locator(".hold-gold")).toHaveCount(2);
        for(const count of await main.locator(".hold-gold").allTextContents()) expect(count).toContain(`Удержание до ${formatWhen(before.hold!.expires_at)}`);
        await expect(main.getByRole("tab",{name:"Сводка"})).toHaveAttribute("aria-selected","true");
        expect(await page.evaluate(()=>document.documentElement.dataset.retryProof)).toBe("same-document");
        await expect(retry).toHaveCount(0);await save("actual-button-recovered");
        await main.getByRole("tab",{name:"Условия"}).click();await expect(main.getByRole("tabpanel",{name:"Условия"})).toBeVisible();
        expect(failed).toBe(width===390?2:1);expect(actualReads).toBe(1);expect(writes).toEqual([]);
        if(width===390){
          responseMode=403;await page.reload();await expect(page.locator("main [role=alert]")).toHaveText("injected read failure");await expect(retry).toHaveCount(0);await save("injected403-no-retry");
        }
      }finally{await context.close();}
    }
    expect(projection(await getJson<Room>(request,path,party.token,party.orgId))).toEqual(projection(before));
  }
});

test("Deal Room hides previously loaded actions when a refresh is denied", async ({ browser, request, baseURL }, info) => {
  test.setTimeout(120_000);
  expect(process.env.BOOKER_RUNTIME_ENV).toBe("test");
  expect(process.env.BOOKER_DATABASE_URL?.startsWith("sqlite:////tmp/")).toBe(true);
  expect(process.env.BOOKER_PAYMENT_PROVIDER).toBe("stub");
  expect(process.env.BOOKER_EMAIL_PROVIDER).toBe("disabled");
  const api = new URL(API_BASE), web = new URL(baseURL!);
  expect([api.hostname, web.hostname]).toEqual(["127.0.0.1", "127.0.0.1"]);
  const start = new Date(Date.now() + 45 * 86_400_000);
  const seed = await seedNegotiation(request, { slotStartsAt: start.toISOString(), slotEndsAt: new Date(start.getTime() + 4 * 3_600_000).toISOString() });
  await postJson(request, `/offers/${seed.offerId}/ack`, seed.owner.token, { side: "supplier", quote_id: seed.quoteId }, seed.owner.orgId);
  await postJson(request, `/offers/${seed.offerId}/ack`, seed.customer.token, { side: "customer", quote_id: seed.quoteId }, seed.customer.orgId);
  const path = `/deal-room/${seed.bookingId}`;
  const before = await getJson<Room>(request, path, seed.customer.token, seed.customer.orgId);
  expect(before.status).toBe("Negotiation");
  expect(before.hold).toBeNull();

  const context = await browser.newContext({ baseURL, viewport: { width: 390, height: 844 }, serviceWorkers: "block", proxy: { server: "http://127.0.0.1:9", bypass: "127.0.0.1" } });
  try {
    let denied = false;
    let deniedStatus = 403;
    let scopeChange = false;
    let pendingScopeRead = false;
    const scopeReadGate: { release: () => void } = { release: () => {} };
    let fakeHoldAcks = 0;
    let deniedReads = 0;
    const unexpectedWrites: string[] = [];
    await context.route(/^https?:\/\//, async route => {
      const request = route.request();
      const url = new URL(request.url());
      if (![web.origin, api.origin].includes(url.origin)) return route.abort();
      if (url.origin === web.origin) return route.continue();
      const cors = { "Access-Control-Allow-Origin": web.origin };
      if (request.method() === "POST" && url.pathname === `/bookings/${seed.bookingId}/hold`) {
        fakeHoldAcks++;
        denied = true;
        return route.fulfill({ status: 200, headers: cors, json: { status: "synthetic acknowledgement only" } });
      }
      if (request.method() === "GET" && url.pathname === path && scopeChange) {
        pendingScopeRead = true;
        await new Promise<void>(resolve => { scopeReadGate.release = resolve; });
        return route.fulfill({ status: 200, headers: cors, json: before });
      }
      if (request.method() === "GET" && url.pathname === path && denied) {
        deniedReads++;
        return route.fulfill({ status: deniedStatus, headers: cors, json: { detail: "Нет доступа к сделке" } });
      }
      if (!["GET", "OPTIONS", "HEAD"].includes(request.method())) {
        if (url.pathname === "/analytics/events") return route.fulfill({ status: 204, headers: cors });
        unexpectedWrites.push(`${request.method()} ${url.pathname}`);
        return route.abort();
      }
      return route.continue();
    });
    const page = await context.newPage();
    await injectSession(page, seed.customer.token, seed.customer.orgId);
    for (const status of [401, 403, 404]) {
      denied = false;
      deniedStatus = status;
      await page.goto(`/deals/${seed.bookingId}`);
      const main = page.locator("main.deal-reference-page");
      await expect(main.getByRole("heading", { name: before.event_title, exact: true })).toBeVisible();
      const hold = main.getByRole("button", { name: "Удержать дату", exact: true });
      await expect(hold).toBeVisible();
      await hold.click();
      await expect(page.locator("main [role=alert]")).toContainText("Нет доступа к сделке");
      await expect(page.getByRole("heading", { name: before.event_title, exact: true })).toHaveCount(0);
      if (status === 403) await expect(page).toHaveTitle("Deal Room · Букер");
      await expect(page.getByRole("button", { name: "Удержать дату", exact: true })).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Повторить загрузку сделки" })).toHaveCount(0);
      await page.screenshot({ path: info.outputPath(`denied-${status}-clears-room.png`), fullPage: true });
    }
    expect(fakeHoldAcks).toBe(3);
    expect(deniedReads).toBe(3);
    expect(unexpectedWrites).toEqual([]);

    denied = false;
    await page.goto(`/deals/${seed.bookingId}`);
    const hold = page.getByRole("button", { name: "Удержать дату", exact: true });
    await expect(hold).toBeVisible();
    scopeChange = true;
    await hold.click();
    await expect.poll(() => pendingScopeRead).toBe(true);
    await page.evaluate(() => {
      localStorage.setItem("booker.token", "rotated-synthetic-token");
      localStorage.setItem("booker.org", "different-synthetic-org");
    });
    scopeReadGate.release();
    await expect(page.locator("main [role=alert]")).toContainText("Доступ к сделке изменился");
    await expect(page).toHaveTitle("Deal Room · Букер");
    await expect(page.getByRole("heading", { name: before.event_title, exact: true })).toHaveCount(0);
    await expect(hold).toHaveCount(0);
    scopeChange = false;

    const after = await getJson<Room>(request, path, seed.customer.token, seed.customer.orgId);
    expect(after.status).toBe(before.status);
    expect(after.hold).toBeNull();
  } finally {
    await context.close();
  }
});

test("Deal Room clears its scope after a real workspace switch and logout in another tab", async ({ browser, request, baseURL }, info) => {
  test.setTimeout(150_000);
  expect(process.env.BOOKER_RUNTIME_ENV).toBe("test");
  expect(process.env.BOOKER_DATABASE_URL).toMatch(/^sqlite:\/\/\/\/tmp\//);
  expect(process.env.BOOKER_PAYMENT_PROVIDER).toBe("stub");
  expect(process.env.BOOKER_EMAIL_PROVIDER).toBe("disabled");
  const api = new URL(API_BASE), web = new URL(baseURL!);
  expect([api.hostname, web.hostname]).toEqual(["127.0.0.1", "127.0.0.1"]);
  const startsAt = new Date(Date.now() + 50 * 86_400_000);
  const seed = await seedNegotiation(request, { slotStartsAt: startsAt.toISOString(), slotEndsAt: new Date(startsAt.getTime() + 4 * 3_600_000).toISOString() });
  await postJson(request, `/offers/${seed.offerId}/ack`, seed.owner.token, { side: "supplier", quote_id: seed.quoteId }, seed.owner.orgId);
  await postJson(request, `/offers/${seed.offerId}/ack`, seed.customer.token, { side: "customer", quote_id: seed.quoteId }, seed.customer.orgId);
  const otherOrg = await postJson<{ id: string }>(request, "/orgs", seed.customer.token, {
    name: `E2E Cross-tab ${Date.now()}`, kind: "customer", confirm_another_workspace: true,
  });
  const path = `/deal-room/${seed.bookingId}`;
  const before = await getJson<Room>(request, path, seed.customer.token, seed.customer.orgId);
  expect(before.status).toBe("Negotiation");

  const context = await browser.newContext({ baseURL, viewport: { width: 390, height: 844 }, serviceWorkers: "block", proxy: { server: "http://127.0.0.1:9", bypass: "127.0.0.1" } });
  let releaseHeldRead = () => {};
  let releasePendingHold = () => {};
  try {
    let blockedHoldPosts = 0;
    let syntheticHoldPosts = 0;
    let activeOrgPosts = 0;
    let unexpectedWrites: string[] = [];
    let holdNextRead = false;
    let roomReads = 0;
    let deferNextHold = false;
    let heldReadStarted = () => {};
    let heldReadPromise = Promise.resolve();
    let readGate = Promise.resolve();
    let holdAckGate = Promise.resolve();
    await context.route(/^https?:\/\//, async route => {
      const req = route.request(), url = new URL(req.url());
      if (url.origin === web.origin) return route.continue();
      if (url.origin !== api.origin) return route.abort();
      const method = req.method();
      if (url.pathname === `/bookings/${seed.bookingId}/hold` && method === "POST") {
        if (deferNextHold) {
          deferNextHold = false;
          syntheticHoldPosts += 1;
          await holdAckGate;
          return route.fulfill({ status: 200, headers: { "Access-Control-Allow-Origin": web.origin }, json: { status: "synthetic acknowledgement" } });
        }
        blockedHoldPosts += 1;
        return route.abort();
      }
      if (url.pathname === "/me/active-org" && method === "POST") {
        activeOrgPosts += 1;
        return route.continue();
      }
      if (url.pathname === "/analytics/events" && method === "POST") return route.fulfill({ status: 204, headers: { "Access-Control-Allow-Origin": web.origin } });
      if (url.pathname === path && method === "GET") roomReads += 1;
      if (url.pathname === path && method === "GET" && holdNextRead) {
        holdNextRead = false;
        const response = await route.fetch();
        heldReadStarted();
        await readGate;
        try { await route.fulfill({ response }); } catch { /* scope invalidation may cancel this synthetic read */ }
        return;
      }
      if (!["GET", "HEAD", "OPTIONS"].includes(method)) {
        unexpectedWrites.push(`${method} ${url.pathname}`);
        return route.abort();
      }
      return route.continue();
    });

    const page = await context.newPage();
    await page.addInitScript(() => {
      window.addEventListener("storage", event => {
        if (!event.isTrusted) return;
        if (event.key !== "booker.org" && event.key !== "booker.token") return;
        const state = window as Window & { __staleDealActionAttempted?: boolean };
        if (state.__staleDealActionAttempted) return;
        const staleHold = Array.from(document.querySelectorAll("button")).find(button => button.textContent?.trim() === "Удержать дату");
        if (staleHold) {
          state.__staleDealActionAttempted = true;
          staleHold.click();
        }
      });
    });
    await injectSession(page, seed.customer.token, seed.customer.orgId);
    await page.goto(`/deals/${seed.bookingId}`);
    const main = page.locator("main.deal-reference-page");
    await expect(main.getByRole("heading", { name: before.event_title, exact: true })).toBeVisible();
    const hold = main.getByRole("button", { name: "Удержать дату", exact: true });
    await expect(hold).toBeVisible();
    await page.evaluate(orgId => window.dispatchEvent(new StorageEvent("storage", { key: "booker.org", newValue: orgId, storageArea: localStorage })), seed.customer.orgId);
    await expect(main.getByRole("heading", { name: before.event_title, exact: true })).toBeVisible();

    const second = await context.newPage();
    await second.setViewportSize({ width: 1440, height: 900 });
    await second.goto("/profile");
    const switcher = second.getByLabel("Рабочее пространство");
    await expect(switcher).toBeVisible();
    await expect(switcher).toHaveValue(seed.customer.orgId);
    const switchTo = async (orgId: string) => {
      const switched = second.waitForResponse(r => r.request().method() === "POST" && new URL(r.url()).pathname === "/me/active-org" && r.status() === 200);
      const navigated = second.waitForNavigation({ waitUntil: "domcontentloaded" });
      await switcher.selectOption(orgId);
      await Promise.all([switched, navigated]);
      await expect(second.getByLabel("Рабочее пространство")).toHaveValue(orgId);
      await expect.poll(() => page.evaluate(() => localStorage.getItem("booker.org"))).toBe(orgId);
    };

    await switchTo(otherOrg.id);
    await expect.poll(() => page.evaluate(() => (window as Window & { __staleDealActionAttempted?: boolean }).__staleDealActionAttempted)).toBe(true);
    await expect(page.getByRole("heading", { name: before.event_title, exact: true })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Удержать дату", exact: true })).toHaveCount(0);
    await expect(page.locator("main [role=alert]")).toContainText("Доступ к сделке изменился");
    await expect(page).toHaveTitle("Deal Room · Букер");
    expect(blockedHoldPosts).toBe(0);
    await page.screenshot({ path: info.outputPath("after-real-workspace-switch-cleared.png"), fullPage: true });

    // A same-scope storage signal must leave the authorized room intact.
    await switchTo(seed.customer.orgId);
    await page.reload();
    await expect(page.getByRole("heading", { name: before.event_title, exact: true })).toBeVisible();
    await page.evaluate(orgId => window.dispatchEvent(new StorageEvent("storage", { key: "booker.org", newValue: orgId, storageArea: localStorage })), seed.customer.orgId);
    await expect(page.getByRole("heading", { name: before.event_title, exact: true })).toBeVisible();

    // A write already in flight is intercepted locally; its late acknowledgement must not trigger a new room read.
    holdAckGate = new Promise<void>(resolve => { releasePendingHold = resolve; });
    deferNextHold = true;
    const readsBeforePendingWrite = roomReads;
    const pendingHold = page.locator(".sticky-cta").getByRole("button", { name: "Удержать дату", exact: true });
    await expect(pendingHold).toBeEnabled();
    await pendingHold.click();
    await expect.poll(() => syntheticHoldPosts).toBe(1);
    await switchTo(otherOrg.id);
    releasePendingHold();
    await expect(page.locator("main [role=alert]")).toContainText("Доступ к сделке изменился");
    await expect.poll(() => roomReads).toBe(readsBeforePendingWrite);
    await expect(page.getByRole("heading", { name: before.event_title, exact: true })).toHaveCount(0);

    // A delayed real scoped read cannot restore room data after the next cross-tab switch.
    await switchTo(seed.customer.orgId);
    await page.reload();
    await expect(page.getByRole("heading", { name: before.event_title, exact: true })).toBeVisible();
    holdNextRead = true;
    heldReadPromise = new Promise<void>(resolve => { heldReadStarted = resolve; });
    readGate = new Promise<void>(resolve => { releaseHeldRead = resolve; });
    await page.reload();
    await heldReadPromise;
    await switchTo(otherOrg.id);
    await expect(page.getByRole("heading", { name: before.event_title, exact: true })).toHaveCount(0);
    releaseHeldRead();
    await expect(page.locator("main [role=alert]")).toContainText("Доступ к сделке изменился");
    await page.waitForTimeout(100);
    await expect(page.getByRole("heading", { name: before.event_title, exact: true })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Удержать дату", exact: true })).toHaveCount(0);
    await page.screenshot({ path: info.outputPath("delayed-read-did-not-restore-room.png"), fullPage: true });

    await switchTo(seed.customer.orgId);
    await page.reload();
    await expect(page.getByRole("heading", { name: before.event_title, exact: true })).toBeVisible();
    await second.getByRole("button", { name: "Выйти", exact: true }).first().click();
    await expect(second).toHaveURL(/\/$/);
    await expect.poll(() => page.evaluate(() => localStorage.getItem("booker.token"))).toBeNull();
    await expect(page.getByRole("heading", { name: before.event_title, exact: true })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Удержать дату", exact: true })).toHaveCount(0);
    await expect(page.locator("main [role=alert]")).toContainText("Доступ к сделке изменился");
    await page.screenshot({ path: info.outputPath("after-real-logout-cleared.png"), fullPage: true });
    expect(blockedHoldPosts).toBe(0);
    expect(syntheticHoldPosts).toBe(1);
    expect(activeOrgPosts).toBe(6);
    expect(unexpectedWrites).toEqual([]);
  } finally {
    releaseHeldRead();
    releasePendingHold();
    await context.close();
  }
});

test("Deal Room review checks the loaded scope before storage notification", async ({ page, request, baseURL }) => {
  expect(process.env.BOOKER_RUNTIME_ENV).toBe("test");
  expect(process.env.BOOKER_DATABASE_URL).toMatch(/^sqlite:\/\/\/\/tmp\//);
  expect(process.env.BOOKER_PAYMENT_PROVIDER).toBe("stub");
  expect(process.env.BOOKER_EMAIL_PROVIDER).toBe("disabled");
  const api = new URL(API_BASE), web = new URL(baseURL!);
  expect([api.hostname, web.hostname]).toEqual(["127.0.0.1", "127.0.0.1"]);
  const start = new Date(Date.now() + 46 * 86_400_000);
  const seed = await seedNegotiation(request, {
    slotStartsAt: start.toISOString(), slotEndsAt: new Date(start.getTime() + 4 * 3_600_000).toISOString(),
  });
  const path = `/deal-room/${seed.bookingId}`;
  const room = await getJson<Room>(request, path, seed.customer.token, seed.customer.orgId);
  let reads = 0;
  const posts: unknown[] = [];
  await page.route(/^https?:\/\//, async route => {
    const req = route.request(), url = new URL(req.url());
    if (url.origin === web.origin) return route.continue();
    if (url.origin !== api.origin) return route.abort();
    const headers = { "Access-Control-Allow-Origin": web.origin };
    // UI-only completed state. Intercept every review before it reaches the API.
    if (url.pathname === path && req.method() === "GET") {
      reads++;
      return route.fulfill({ headers, json: { ...room, status: "Completed", reviews: { can_submit: true } } });
    }
    if (url.pathname === `/bookings/${seed.bookingId}/reviews` && req.method() === "POST") {
      posts.push(req.postDataJSON());
      return route.fulfill({ headers, json: { id: "synthetic-review" } });
    }
    if (!["GET", "OPTIONS", "HEAD"].includes(req.method())) return route.abort();
    return route.continue();
  });
  await injectSession(page, seed.customer.token, seed.customer.orgId);
  for (const key of ["booker.org", "booker.token", null]) {
    await page.goto(`/deals/${seed.bookingId}`);
    const panel = page.getByTestId("deal-review-panel");
    await panel.getByLabel("Комментарий").fill("Тестовый отзыв");
    const before = reads;
    // One JavaScript task models a submit before the cross-tab storage event arrives.
    await panel.locator("form").evaluate((form, key) => {
      if (key) localStorage.setItem(key, "synthetic-other-scope");
      (form as HTMLFormElement).requestSubmit();
    }, key);
    if (key) {
      await expect(page.getByRole("alert").filter({ hasText: "Доступ к сделке изменился" })).toBeVisible({ timeout: 3000 });
      await expect(panel).toHaveCount(0);
      expect(reads).toBe(before);
      expect(posts).toEqual([]);
      await injectSession(page, seed.customer.token, seed.customer.orgId);
    } else {
      await expect.poll(() => reads).toBe(before + 1);
      expect(posts).toEqual([{ rating: 5, text: "Тестовый отзыв" }]);
    }
  }
});
