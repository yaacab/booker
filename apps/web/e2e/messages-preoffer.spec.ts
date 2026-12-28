import { expect, test } from "@playwright/test";
import { API_BASE, DEMO_ACCOUNTS, fetchMe, getJson, injectSession, login, seedRequestAwaitingOffer } from "./helpers";

test("real pre-offer inbox threads remain readable and become the same authorized deal after offer", async ({ browser, request, baseURL }, info) => {
  test.setTimeout(180_000);
  expect(process.env.BOOKER_RUNTIME_ENV).toBe("test");
  expect(process.env.BOOKER_ALLOW_DEMO_SEED).toBe("1");
  expect(process.env.BOOKER_DATABASE_URL?.startsWith("sqlite:////tmp/")).toBe(true);
  const apiOrigin=new URL(API_BASE).origin, webOrigin=new URL(baseURL!).origin;
  expect(new URL(apiOrigin).hostname).toBe("127.0.0.1");
  expect(new URL(webOrigin).hostname).toBe("127.0.0.1");
  const api=new URL(apiOrigin), web=new URL(webOrigin);
  expect(api.protocol).toBe("http:"); expect(web.protocol).toBe("http:");
  expect(api.port && api.port!=="8000" && web.port && web.port!=="3000" && apiOrigin!==webOrigin).toBe(true);
  expect(process.env.BOOKER_UPLOAD_DIR?.startsWith("/tmp/")).toBe(true);
  expect(process.env.BOOKER_E2E_TOKEN_CACHE?.startsWith("/tmp/")).toBe(true);
  expect(process.env.BOOKER_PAYMENT_PROVIDER).toBe("stub");
  expect(process.env.BOOKER_EMAIL_PROVIDER).toBe("disabled");
  expect(process.env.BOOKER_SMS_PROVIDER || "disabled").toBe("disabled");
  expect(process.env.BOOKER_PUSH_PROVIDER || "disabled").toBe("disabled");
  expect(process.env.BOOKER_CORS_ORIGINS).toBe(webOrigin);
  const owner=await login(request,DEMO_ACCOUNTS.artist);
  const artistOrg=(await fetchMe(request,owner.token)).organizations.find(o=>o.kind==="artist")!;
  const outsider=await login(request,DEMO_ACCOUNTS.customer);
  const outsiderOrg=(await fetchMe(request,outsider.token)).organizations.find(o=>o.kind==="customer")!;
  const seed=await seedRequestAwaitingOffer(request);
  expect(seed.artistOrgId).toBe(artistOrg.id);
  const parties=[
    {role:"performer",title:"Сообщения исполнителя",token:seed.ownerToken,orgId:seed.artistOrgId},
    {role:"customer",title:"Сообщения",token:seed.customerToken,orgId:seed.customerOrgId},
  ];
  const foreignHeaders={Authorization:`Bearer ${outsider.token}`,"X-Booker-Org":outsiderOrg.id};
  const headers=(p:typeof parties[number])=>({Authorization:`Bearer ${p.token}`,"X-Booker-Org":p.orgId});
  const conversationEndpoint=`/requests/${seed.requestId}/conversation`;
  type Thread={conversation_id:string;request_id:string;booking_id:string|null;deal_path:string|null;unread_count:number;last_message:{body:string;created_at:string}|null};
  const inbox=async(p:typeof parties[number])=>(await getJson<{items:Thread[]}>(request,"/messages/inbox",p.token,p.orgId)).items.find(i=>i.request_id===seed.requestId)!;
  const conversation=async(p:typeof parties[number])=>getJson<{conversation_id:string;booking_id:string|null;messages:{body:string}[]}>(request,conversationEndpoint,p.token,p.orgId);
  const message="E2E: Проверим технический райдер.";
  const sent=await request.post(API_BASE+`/requests/${seed.requestId}/messages`,{headers:headers(parties[1]),data:{body:message,idempotency_key:"e2e-preoffer-hub-message"}});
  expect(sent.status()).toBe(200);
  const original=await conversation(parties[1]);
  expect(original.booking_id).toBeNull();
  expect((await request.get(API_BASE+conversationEndpoint,{headers:foreignHeaders})).status()).toBe(404);
  expect((await getJson<{items:Thread[]}>(request,"/messages/inbox",outsider.token,outsiderOrg.id)).items.some(i=>i.request_id===seed.requestId)).toBe(false);
  const widths=[{width:390,height:844},{width:1440,height:900}];
  for(const party of parties){
    const expected=await inbox(party);
    expect(expected.conversation_id).toBe(original.conversation_id);
    expect(expected.booking_id).toBeNull();
    expect(expected.deal_path).toBeNull();
    expect(expected.last_message?.body).toBe(message);
    for(const viewport of widths){
      const context=await browser.newContext({baseURL,viewport,reducedMotion:"reduce",serviceWorkers:"block",proxy:{server:"http://127.0.0.1:9",bypass:"127.0.0.1"}});
      try{
        let writes=0;
        await context.route(url=>url.protocol==="http:"||url.protocol==="https:",route=>{
          const u=new URL(route.request().url());
          if(![apiOrigin,webOrigin].includes(u.origin))return route.abort();
          if(u.origin===apiOrigin&&!["GET","OPTIONS"].includes(route.request().method())&&/^\/(requests|bookings|deal-room|conversations)(\/|$)/.test(u.pathname)){
            writes++;return route.abort();
          }
          return route.continue();
        });
        const page=await context.newPage();
        const path=`/cabinet/${party.role}/messages`;
        await page.goto(path);
        // The shared header also has a legitimate sign-in link; check this hub's own guest action.
        const guestLogin=page.locator("#content").getByRole("link",{name:"Войти",exact:true});
        await expect(guestLogin).toBeVisible();
        await expect(guestLogin).toHaveAttribute("href",`/login?next=${encodeURIComponent(`/cabinet/${party.role}`)}`);
        await injectSession(page,party.token,party.orgId);
        let fail=true;
        const scopes:(string|undefined)[]=[];
        await page.route(API_BASE+"/messages/inbox",route=>{
          if(route.request().method()==="GET"){
            scopes.push(route.request().headers()["x-booker-org"]);
            if(fail)return route.fulfill({status:503,json:{detail:"synthetic read failure"},headers:{"Access-Control-Allow-Origin":webOrigin}});
          }
          return route.continue();
        });
        await page.goto(path);
        await expect(page.getByRole("alert").filter({hasText:"Сервис временно недоступен"})).toBeVisible();
        await expect(page.getByRole("heading",{name:"Пока тихо"})).toHaveCount(0);
        fail=false;
        const recovered=page.waitForResponse(res=>res.request().method()==="GET"&&new URL(res.url()).pathname==="/messages/inbox"&&res.status()===200);
        await page.getByRole("button",{name:"Повторить загрузку сообщений"}).click();await recovered;
        expect(new Set(scopes)).toEqual(new Set([party.orgId]));
        const row=page.locator(".inbox-row").filter({has:page.getByRole("heading",{name:seed.eventTitle,exact:true})});
        // Old Link receives actual null and crashes the entire hub.
        const initial=await row.isVisible().catch(()=>false);
        if(!initial)await Promise.race([row.waitFor({state:"visible"}),page.getByRole("heading",{name:"Не удалось открыть экран"}).waitFor({state:"visible"})]).catch(()=>{});
        await page.screenshot({path:info.outputPath(`pre-${party.role}-${viewport.width}.png`)});
        expect.soft(await page.getByRole("heading",{name:"Не удалось открыть экран"}).count()).toBe(0);
        expect.soft(await row.count()).toBe(1);
        if(await row.count()){
          await expect(row.getByText(message,{exact:true})).toBeVisible();
          await expect(row.getByText("Диалог по заявке · сделка ещё не создана")).toBeVisible();
          await expect(row.getByText(`Непрочитанных: ${expected.unread_count}`,{exact:true})).toBeVisible();
          await expect(row.locator("time")).toHaveAttribute("datetime",expected.last_message!.created_at);
          await expect(row.getByRole("link",{name:"Открыть переписку"})).toHaveCount(0);
          await expect(row.getByRole("link",{name:"Открыть диалог",exact:true})).toHaveAttribute("href",`/cabinet/${party.role}/messages?request=${encodeURIComponent(seed.requestId)}`);
        }
        expect(await page.locator('a[href="/deals/null"]').count()).toBe(0);
        await expect(page).toHaveTitle(party.title);
        expect(writes).toBe(0);
      }finally{await context.close();}
    }
  }
  const requests=await getJson<{items:{id:string;slot_id:string}[]}>(request,`/requests?organization_id=${seed.artistOrgId}`,seed.ownerToken,seed.artistOrgId);
  const slot=requests.items.find(i=>i.id===seed.requestId)!.slot_id;
  const offer=await request.post(API_BASE+`/requests/${seed.requestId}/offers`,{headers:headers(parties[0]),data:{honorarium_rub:100000,slot_id:slot}});
  expect(offer.status()).toBe(200);
  const booking=(await offer.json()).booking_id as string;
  expect(booking).toBeTruthy();
  for(const party of parties){
    const expected=await inbox(party);
    expect(expected.conversation_id).toBe(original.conversation_id);
    expect(expected.booking_id).toBe(booking);
    expect(expected.deal_path).toBe(`/deals/${booking}`);
    expect((await conversation(party)).messages.some(m=>m.body===message)).toBe(true);
    for(const viewport of widths){
      const context=await browser.newContext({baseURL,viewport,reducedMotion:"reduce",serviceWorkers:"block",proxy:{server:"http://127.0.0.1:9",bypass:"127.0.0.1"}});
      try{
        await context.route(url=>url.protocol==="http:"||url.protocol==="https:",route=>[apiOrigin,webOrigin].includes(new URL(route.request().url()).origin)?route.continue():route.abort());
        const page=await context.newPage();await injectSession(page,party.token,party.orgId);
        await page.goto(`/cabinet/${party.role}/messages`);
        const row=page.locator(".inbox-row").filter({has:page.getByRole("heading",{name:seed.eventTitle,exact:true})});
        const open=row.getByRole("link",{name:"Открыть переписку"});
        await expect(open).toHaveAttribute("href",expected.deal_path!);
        await page.screenshot({path:info.outputPath(`post-${party.role}-${viewport.width}.png`)});
        await open.click();
        await expect(page.getByTestId("deal-room-accents")).toBeVisible({timeout:20000});
        await page.getByRole("tab",{name:"Чат"}).click();
        await expect(page.locator(".msg.chat").filter({hasText:message})).toHaveCount(1);
      }finally{await context.close();}
    }
  }
  expect((await request.get(API_BASE+`/deal-room/${booking}`,{headers:foreignHeaders})).status()).toBe(403);
  expect((await getJson<{items:Thread[]}>(request,"/messages/inbox",outsider.token,outsiderOrg.id)).items.some(i=>i.request_id===seed.requestId)).toBe(false);
});
