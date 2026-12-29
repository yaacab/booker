import { expect, test } from "@playwright/test";
import { API_BASE, DEMO_ACCOUNTS, fetchMe, getJson, injectSession, login, postJson, register, seedRequestAwaitingOffer } from "./helpers";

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
  const widths=[{width:320,height:640},{width:390,height:844},{width:1440,height:900}];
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
        await page.screenshot({path:info.outputPath(`guest-${party.role}-${viewport.width}.png`)});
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
        await page.screenshot({path:info.outputPath(`error-${party.role}-${viewport.width}.png`)});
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
          const open=row.getByRole("link",{name:"Открыть диалог",exact:true});
          await expect(open).toHaveAttribute("href",`/cabinet/${party.role}/messages?request=${encodeURIComponent(seed.requestId)}`);
          await open.focus();await page.keyboard.press("Tab");await page.keyboard.press("Shift+Tab");await expect(open).toBeFocused();
          const geometry=await open.evaluate(el=>{const r=el.getBoundingClientRect();const hit=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2);return{width:document.documentElement.scrollWidth,height:r.height,focus:el.matches(":focus-visible"),hit:el===hit||el.contains(hit),outline:getComputedStyle(el).outlineStyle};});
          console.log(JSON.stringify({role:party.role,viewport,geometry}));expect(geometry.width).toBe(viewport.width);expect(geometry.focus).toBe(true);expect(geometry.hit).toBe(true);expect(geometry.outline).not.toBe("none");
          await page.screenshot({path:info.outputPath(`keyboard-pre-${party.role}-${viewport.width}.png`)});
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
        await expect(row.getByText(/Согласование/)).toBeVisible();
        await expect(row.getByText(/Negotiation/)).toHaveCount(0);
        expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBe(viewport.width);
        if(party.role==="customer"&&viewport.width===390){
          const unknown=async(route:import("@playwright/test").Route)=>{const response=await route.fetch();const body=await response.json();body.items=body.items.map((row:Thread)=>row.request_id===seed.requestId?{...row,booking_status:"UnknownFutureState"}:row);await route.fulfill({response,json:body});};
          await page.route(API_BASE+"/messages/inbox",unknown);await page.reload();
          await expect(row.getByText(/Статус уточняется/)).toBeVisible();await expect(row.getByText(/UnknownFutureState/)).toHaveCount(0);
          await expect(open).toHaveAttribute("href",expected.deal_path!);
          await page.screenshot({path:info.outputPath("post-customer-390-mock-unknown-status.png")});
          await page.unroute(API_BASE+"/messages/inbox",unknown);await page.reload();await expect(row.getByText(/Согласование/)).toBeVisible();
        }
        await open.focus();await page.keyboard.press("Tab");await page.keyboard.press("Shift+Tab");await expect(open).toBeFocused();
        const postGeometry=await open.evaluate(el=>{const r=el.getBoundingClientRect();const hit=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2);return{width:document.documentElement.scrollWidth,height:r.height,focus:el.matches(":focus-visible"),hit:el===hit||el.contains(hit),outline:getComputedStyle(el).outlineStyle};});
        expect(postGeometry.width).toBe(viewport.width);expect(postGeometry.focus).toBe(true);expect(postGeometry.hit).toBe(true);expect(postGeometry.outline).not.toBe("none");
        console.log(JSON.stringify({role:party.role,viewport,postGeometry}));await page.screenshot({path:info.outputPath(`keyboard-post-${party.role}-${viewport.width}.png`)});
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

test("loaded inbox follows the current workspace across tabs and never restores stale previews", async ({browser,request,baseURL},info)=>{
  test.setTimeout(120_000);
  const api=new URL(API_BASE),web=new URL(baseURL!);
  expect(process.env.BOOKER_RUNTIME_ENV).toBe("test");
  expect(process.env.BOOKER_DATABASE_URL).toMatch(/^sqlite:\/\/\/\/tmp\//);
  expect(api.hostname).toBe("127.0.0.1");expect(web.hostname).toBe("127.0.0.1");
  const user=await register(request,`e2e-inbox-scope-${Date.now()}@booker.test`,"E2E Владелец");
  const catalog=await getJson<{items:{id:string;name:string}[]}>(request,"/catalog/search?city=Москва&category=dj",user.token);
  const artist=catalog.items.find(x=>x.name==="DJ Nova")!;expect(artist).toBeTruthy();
  const make=async(label:string)=>{
    const org=await postJson<{id:string}>(request,"/orgs",user.token,{name:`E2E Пространство ${label}`,kind:"customer",city:"Москва",confirm_another_workspace:true});
    const title=`E2E Событие ${label}`,body=`E2E Приватное сообщение ${label}`;
    const event=await postJson<{id:string}>(request,"/events",user.token,{organization_id:org.id,title,city:"Москва",event_date:new Date(Date.now()+45*86400_000).toISOString(),guest_count:50},org.id);
    const asked=await postJson<{id:string}>(request,`/events/${event.id}/requests`,user.token,{resource_type:"artist",resource_id:artist.id},org.id);
    await postJson(request,`/requests/${asked.id}/messages`,user.token,{body,idempotency_key:`e2e-inbox-scope-${label}`},org.id);
    return {org:org.id,requestId:asked.id,title,body};
  };
  const a=await make("A"),b=await make("B");
  const members=(await fetchMe(request,user.token)).organizations;expect(members.find(o=>o.id===a.org)?.role).toBe("owner");expect(members.find(o=>o.id===b.org)?.role).toBe("owner");
  type Inbox={items:{request_id:string;viewer_org_id:string;event_title:string;last_message:{body:string};unread_count:number}[]};
  const read=(org:string)=>getJson<Inbox>(request,"/messages/inbox",user.token,org);
  const beforeA=await read(a.org),beforeB=await read(b.org);
  expect(beforeA.items).toMatchObject([{request_id:a.requestId,viewer_org_id:a.org,event_title:a.title,last_message:{body:a.body}}]);
  expect(beforeB.items).toMatchObject([{request_id:b.requestId,viewer_org_id:b.org,event_title:b.title,last_message:{body:b.body}}]);
  for(const viewport of [{width:390,height:844},{width:1440,height:900}]){
    const context=await browser.newContext({baseURL,viewport,reducedMotion:"reduce",serviceWorkers:"block",proxy:{server:"http://127.0.0.1:9",bypass:"127.0.0.1"}});
    let mode:"actual"|"hold-a"|"fail-b"="actual",release=()=>{},heldReady=()=>{},held=false;
    let hold=Promise.resolve(),started=Promise.resolve();
    const reads:string[]=[],workspaceSwitches:string[]=[],unexpectedWrites:string[]=[];
    try{
      await context.route(u=>u.protocol==="http:"||u.protocol==="https:",async route=>{
        const req=route.request(),u=new URL(req.url()),method=req.method();
        if(u.origin===web.origin)return route.continue();
        if(u.origin!==api.origin)return route.abort();
        if(u.pathname==="/messages/inbox"&&method==="GET"){
          const org=req.headers()["x-booker-org"]||"";reads.push(org);
          if(mode==="hold-a"&&org===a.org&&!held){
            held=true;const response=await route.fetch();heldReady();await hold;
            // A workspace change can abort the browser request before the delayed
            // actual scoped response is released. Either outcome must hide A.
            try{await route.fulfill({response});}catch{/* aborted as intended */}
            return;
          }
          if(mode==="fail-b"&&org===b.org)return route.fulfill({status:503,json:{detail:"Synthetic current-workspace failure"},headers:{"Access-Control-Allow-Origin":web.origin}});
        }
        if(method==="POST"&&u.pathname==="/me/active-org"){workspaceSwitches.push(req.postDataJSON().organization_id);return route.continue();}
        if(method==="POST"&&u.pathname==="/analytics/events")return route.fulfill({status:204,headers:{"Access-Control-Allow-Origin":web.origin}});
        if(!["GET","HEAD","OPTIONS"].includes(method)){unexpectedWrites.push(method+" "+u.pathname);return route.abort();}
        return route.continue();
      });
      const page=await context.newPage();const errors:string[]=[];page.on("pageerror",e=>errors.push(e.message));
      await injectSession(page,user.token,a.org);
      const path="/cabinet/customer/messages";
      await page.goto(path);
      const content=page.locator("#content"),row=(fixture:typeof a)=>content.locator(".inbox-row").filter({has:page.getByRole("heading",{name:fixture.title,exact:true})});
      const verify=async(fixture:typeof a,other:typeof a)=>{
        await expect(row(fixture)).toHaveCount(1);
        await expect(row(fixture).getByText(fixture.body,{exact:true})).toBeVisible();
        await expect(row(fixture).getByRole("link",{name:"Открыть диалог"})).toHaveAttribute("href",`${path}?request=${encodeURIComponent(fixture.requestId)}`);
        await expect(row(other)).toHaveCount(0);await expect(content.getByText(other.body,{exact:true})).toHaveCount(0);
      };
      await verify(a,b);
      const second=await context.newPage();await second.goto("/profile");
      const select=second.getByLabel("Активное пространство");
      await expect(select).toHaveValue(a.org);
      const switchTo=async(org:string)=>{
        const switched=second.waitForResponse(r=>r.request().method()==="POST"&&new URL(r.url()).pathname==="/me/active-org"&&r.status()===200);
        await select.selectOption(org);await switched;
        await expect.poll(()=>page.evaluate(()=>localStorage.getItem("booker.org"))).toBe(org);
      };
      // Genuine storage event comes from a successful UI switch in a second tab.
      await switchTo(b.org);
      await expect(row(a),"old loaded preview after cross-tab switch").toHaveCount(0);
      await expect(content.getByText(a.body,{exact:true})).toHaveCount(0);
      await expect(row(b),"fresh active workspace").toHaveCount(1);
      await page.screenshot({path:info.outputPath(`${viewport.width}-cross-tab-switch.png`)});
      await verify(b,a);
      // A's GET starts but must be discarded when a second real switch returns to B.
      mode="hold-a";held=false;hold=new Promise<void>(r=>{release=r});started=new Promise<void>(r=>{heldReady=r});
      await switchTo(a.org);
      const didStart=await Promise.race([started.then(()=>true),new Promise<boolean>(r=>setTimeout(()=>r(false),5000))]);
      expect(didStart,"new scoped read after switch").toBe(true);
      await expect(content.getByRole("status")).toContainText("Загрузка");
      await expect(row(b)).toHaveCount(0);await expect(row(a)).toHaveCount(0);
      mode="actual";await switchTo(b.org);await verify(b,a);
      release();await page.waitForTimeout(350);await verify(b,a);
      // Current B failure never resurrects A; retry must use B's explicit header.
      await switchTo(a.org);
      await verify(a,b);mode="fail-b";await switchTo(b.org);
      const error=content.getByRole("alert").filter({hasText:"Сервис временно недоступен"});
      await expect(error,"current workspace read failure").toBeVisible();await expect(row(a)).toHaveCount(0);await expect(row(b)).toHaveCount(0);
      mode="actual";const readCount=reads.length;
      await content.getByRole("button",{name:"Повторить загрузку сообщений"}).click();await verify(b,a);
      expect(reads.slice(readCount)).toEqual([b.org]);
      await page.screenshot({path:info.outputPath(`${viewport.width}-retry-current.png`)});
      // Same-tab switch is a supported full navigation, not a hidden local state change.
      if(viewport.width===1440){
        // A fresh document initializes the independently mounted header selector
        // from the active B scope before exercising its own navigation contract.
        await page.reload();await verify(b,a);
        const workspace=page.getByLabel("Рабочее пространство");
        await expect(workspace).toBeVisible();
        const switched=page.waitForResponse(r=>r.request().method()==="POST"&&new URL(r.url()).pathname==="/me/active-org"&&r.status()===200);
        await workspace.selectOption(a.org);await switched;
        await expect(page).toHaveURL(/\/cabinet\/customer$/);
        await page.goto(path);await verify(a,b);
      }
      expect(unexpectedWrites).toEqual([]);expect.soft(errors).toEqual([]);
      expect(reads.every(org=>org===a.org||org===b.org)).toBe(true);
      console.log(JSON.stringify({width:viewport.width,reads,workspaceSwitches,unexpectedWrites,errors}));
    }finally{release();await context.close();}
  }
  expect(await read(a.org)).toEqual(beforeA);expect(await read(b.org)).toEqual(beforeB);
});
