import { expect, test, type Page } from "@playwright/test";
import { API_BASE, getJson, injectSession, postJson, register, seedCrossRoleEvent } from "./helpers";

const messagePath=(role:string,id:string)=>`/cabinet/${role}/messages?request=${encodeURIComponent(id)}`;
type Subject={role:string;token:string;orgId:string};
type Conversation={conversation_id:string;request_id:string;booking_id:string|null;viewer_org_id:string;viewer_side:string;can_write:boolean;messages:{id:string;body:string}[]};

test("real text chat before proposal is scoped, replay-safe, and remains the same deal history",async({browser,request,baseURL},info)=>{
  test.setTimeout(180_000);
  expect(process.env.BOOKER_RUNTIME_ENV).toBe("test");
  expect(process.env.BOOKER_ALLOW_DEMO_SEED).toBe("1");
  expect(process.env.BOOKER_DATABASE_URL?.startsWith("sqlite:////tmp/")).toBe(true);
  const apiOrigin=new URL(API_BASE).origin,webOrigin=new URL(baseURL!).origin;
  expect(new URL(apiOrigin).hostname).toBe("127.0.0.1");expect(new URL(webOrigin).hostname).toBe("127.0.0.1");

  const seed=await seedCrossRoleEvent(request);
  const customer:Subject={role:"customer",token:seed.customer.token,orgId:seed.customer.orgId};
  const artist:Subject={role:"performer",token:seed.artist.token,orgId:seed.artist.orgId};
  const venue:Subject={role:"venue",token:seed.venue.token,orgId:seed.venue.orgId};
  const ids={artist:seed.artistRequestId,venue:seed.venueRequestId};
  const endpoint=(id:string)=>`/requests/${id}/conversation`;
  const read=(subject:Subject,id:string)=>getJson<Conversation>(request,endpoint(id),subject.token,subject.orgId);
  const beforeArtist=await read(customer,ids.artist),beforeVenue=await read(customer,ids.venue);
  expect(beforeArtist.booking_id).toBeNull();expect(beforeVenue.booking_id).toBeNull();
  expect(beforeArtist.conversation_id).not.toBe(beforeVenue.conversation_id);
  const viewer=await register(request,`e2e-chat-viewer-${Date.now()}@booker.test`,"E2E observer");
  for(const party of [artist,venue])await postJson(request,`/orgs/${party.orgId}/members`,party.token,{user_id:viewer.user_id,role:"viewer"},party.orgId);
  const outsiderOrg=await postJson<{id:string}>(request,"/orgs",viewer.token,{name:"E2E unrelated workspace",kind:"customer"});

  const make=async(subject:Subject|null,width:number)=>{
    const ctx=await browser.newContext({baseURL,viewport:{width,height:width===390?844:900},reducedMotion:"reduce",serviceWorkers:"block",proxy:{server:"http://127.0.0.1:9",bypass:"127.0.0.1"}});
    await ctx.route(url=>url.protocol==="http:"||url.protocol==="https:",route=>{
      const u=new URL(route.request().url());return [apiOrigin,webOrigin].includes(u.origin)?route.continue():route.abort();
    });
    const page=await ctx.newPage();
    if(subject)await injectSession(page,subject.token,subject.orgId);
    return {ctx,page};
  };
  const panel=(p:Page)=>p.getByTestId("request-conversation");
  const input=(p:Page)=>panel(p).getByRole("textbox",{name:"Сообщение"});
  const send=(p:Page)=>panel(p).getByRole("button",{name:"Отправить",exact:true});
  async function shot(p:Page,label:string){
    await expect.poll(()=>p.evaluate(()=>document.documentElement.scrollWidth)).toBe(p.viewportSize()!.width);
    await p.screenshot({path:info.outputPath(`${label}.png`)});
  }
  const customerText="E2E клиент: уточним время монтажа до оффера.";
  const artistText="E2E артист: подготовим технический райдер.";
  const venueText="E2E площадка: обсудим план зала.";
  const venueCustomerText="E2E клиент: отдельный вопрос площадке.";
  const sendOnce=async(p:Page,id:string,body:string)=>{
    await input(p).fill(body);
    await p.keyboard.press("Tab");await expect(send(p)).toBeFocused();
    const response=p.waitForResponse(r=>r.url()===API_BASE+`/requests/${id}/messages`&&r.request().method()==="POST");
    await p.keyboard.press("Enter");expect((await response).status()).toBe(200);
    await expect(input(p)).toHaveValue("");
    await expect(panel(p).getByText(body,{exact:true})).toHaveCount(1);
  };

  await test.step("customer opens actual event request and writes pre-offer",async()=>{
    const {ctx,page}=await make(customer,1440);
    try{
      await page.goto(`/events/${seed.eventId}`);
      const entry=page.getByRole("link",{name:"Открыть диалог",exact:true}).and(page.locator(`[href="${messagePath("customer",ids.artist)}"]`)).first();
      await expect(entry).toBeVisible();
      await entry.click();await expect(page).toHaveURL(url=>url.searchParams.get("request")===ids.artist);
      await expect(panel(page).getByText("Заявка отправлена. Общение доступно обеим сторонам.",{exact:true})).toBeVisible();
      await expect(input(page)).toHaveAttribute("maxlength","8000");await expect(send(page)).toBeDisabled();
      await sendOnce(page,ids.artist,customerText);
      await shot(page,"customer-artist-pending");
      const heading=panel(page).getByRole("heading",{name:"Диалог по заявке",exact:true});
      await heading.evaluate(el=>window.scrollTo({top:scrollY+el.getBoundingClientRect().top-24,behavior:"instant"}));
      const geometry=await heading.evaluate(el=>{
        const header=document.querySelector("header.top")!;
        const range=document.createRange();range.selectNodeContents(el);
        const r=range.getClientRects()[0],x=r.left+Math.min(8,r.width/2),y=r.top+r.height/2;
        const hit=document.elementFromPoint(x,y);
        return {headerPosition:getComputedStyle(header).position,headerBottom:header.getBoundingClientRect().bottom,scrollY,
          y,headingHit:hit===el||el.contains(hit),headerHit:header.contains(hit)};
      });
      console.log(JSON.stringify({desktopConversationHeader:geometry}));
      await shot(page,"customer-desktop-header-scroll");
      expect(geometry.scrollY).toBeGreaterThan(0);
      expect(geometry.headerBottom).toBeLessThanOrEqual(0);
      expect(geometry.headingHit).toBe(true);
      expect(geometry.headerHit).toBe(false);
      await page.evaluate(()=>window.scrollTo(0,0));await shot(page,"customer-desktop-top");
      expect((await read(customer,ids.artist)).messages.filter(m=>m.body===customerText)).toHaveLength(1);
      expect((await read(customer,ids.artist)).booking_id).toBeNull();
      await panel(page).getByRole("link",{name:"К сообщениям"}).click();
      const venueLink=page.locator(".inbox-row").getByRole("link",{name:"Открыть диалог",exact:true}).and(page.locator(`[href="${messagePath("customer",ids.venue)}"]`));
      await expect(venueLink).toBeVisible();await venueLink.click();
      await expect(panel(page).getByText(customerText,{exact:true})).toHaveCount(0);
      await sendOnce(page,ids.venue,venueCustomerText);
      expect((await read(customer,ids.venue)).booking_id).toBeNull();
    }finally{await ctx.close();}
  });

  await test.step("artist sees only authorized pre-offer thread and retries lost acknowledgement exactly once",async()=>{
    const {ctx,page}=await make(artist,390);
    try{
      await page.goto("/cabinet/performer/requests");
      const entry=page.getByTestId("performer-requests-inbox").getByRole("link",{name:"Открыть диалог",exact:true});
      await expect(entry).toHaveAttribute("href",messagePath("performer",ids.artist));await entry.click();
      await expect(panel(page).getByText(customerText,{exact:true})).toBeVisible();
      await expect(panel(page).getByText(venueCustomerText,{exact:true})).toHaveCount(0);
      await page.evaluate(()=>window.scrollTo(0,0));await shot(page,"artist-dialog-top-390");
      const posts:{body:string;idempotency_key:string}[]=[],actual:{id:string;idempotent:boolean}[]=[];
      await page.route(API_BASE+`/requests/${ids.artist}/messages`,async route=>{
        if(route.request().method()!=="POST")return route.continue();
        posts.push(route.request().postDataJSON());
        expect(route.request().headers()["x-booker-org"]).toBe(artist.orgId);
        const result=await route.fetch();expect(result.status()).toBe(200);actual.push(await result.json());
        if(posts.length===1)return route.fulfill({status:503,json:{detail:"synthetic lost ACK"},headers:{"Access-Control-Allow-Origin":webOrigin}});
        return route.fulfill({response:result});
      });
      await input(page).fill(artistText);
      const first=page.waitForResponse(r=>r.url()===API_BASE+`/requests/${ids.artist}/messages`&&r.status()===503);await send(page).click();await first;
      await expect(panel(page).getByRole("alert")).toContainText("Сервис временно недоступен");
      await expect(input(page)).toHaveValue(artistText);await shot(page,"artist-lost-ack");
      expect((await read(artist,ids.artist)).messages.filter(m=>m.body===artistText)).toHaveLength(1);
      const retryResponse=page.waitForResponse(r=>r.url()===API_BASE+`/requests/${ids.artist}/messages`&&r.status()===200);
      await panel(page).getByRole("button",{name:"Повторить отправку",exact:true}).click();await retryResponse;
      await expect(input(page)).toHaveValue("");await expect(panel(page).getByText(artistText,{exact:true})).toHaveCount(1);
      expect(posts).toHaveLength(2);expect(posts[1]).toEqual(posts[0]);expect(posts[0].idempotency_key).toBeTruthy();
      expect(actual[0].idempotent).toBe(false);expect(actual[1]).toEqual({id:actual[0].id,idempotent:true});
      expect((await read(artist,ids.artist)).messages.filter(m=>m.body===artistText)).toHaveLength(1);
      await shot(page,"artist-preoffer-390");
    }finally{await ctx.close();}
  });

  await test.step("venue separate thread, exact GET failure then read-only retry",async()=>{
    const {ctx,page}=await make(venue,390);
    try{
      await page.goto("/cabinet/venue/requests");
      const entry=page.getByTestId("performer-requests-inbox").getByRole("link",{name:"Открыть диалог",exact:true});
      await expect(entry).toHaveAttribute("href",messagePath("venue",ids.venue));
      let fail=true;const scopes:string[]=[];
      await page.route(API_BASE+endpoint(ids.venue),route=>{
        if(route.request().method()==="GET"){
          scopes.push(route.request().headers()["x-booker-org"]);
          if(fail)return route.fulfill({status:503,json:{detail:"synthetic read failure"},headers:{"Access-Control-Allow-Origin":webOrigin}});
        }
        return route.continue();
      });
      await entry.click();await expect(panel(page).getByRole("alert")).toContainText("Сервис временно недоступен");
      await expect(input(page)).toHaveCount(0);
      fail=false;await panel(page).getByRole("button",{name:"Повторить загрузку диалога"}).click();
      await expect(panel(page).getByText(venueCustomerText,{exact:true})).toBeVisible();
      expect(new Set(scopes)).toEqual(new Set([venue.orgId]));
      await expect(panel(page).getByText(customerText,{exact:true})).toHaveCount(0);
      await sendOnce(page,ids.venue,venueText);await shot(page,"venue-preoffer-390");
      expect((await read(venue,ids.venue)).booking_id).toBeNull();
    }finally{await ctx.close();}
  });

  await test.step("fresh denied scope before send clears old view and never posts",async()=>{
    const {ctx,page}=await make(venue,390);
    try{
      await page.goto(messagePath("venue",ids.venue));
      await expect(panel(page).getByText(venueText,{exact:true})).toBeVisible();
      let writes=0;
      await page.route(API_BASE+endpoint(ids.venue),route=>route.request().method()==="GET"
        ? route.fulfill({status:409,json:{detail:"synthetic active workspace changed at server"},headers:{"Access-Control-Allow-Origin":webOrigin}})
        : route.continue());
      page.on("request",r=>{if(r.method()==="POST"&&new URL(r.url()).pathname===`/requests/${ids.venue}/messages`)writes++;});
      await input(page).fill("E2E не отправлять при отказе доступа.");
      await send(page).click();
      await expect(panel(page).getByText("Диалог недоступен в выбранном рабочем пространстве.")).toBeVisible();
      await expect(panel(page).getByText(venueText,{exact:true})).toHaveCount(0);
      await expect(input(page)).toHaveCount(0);expect(writes).toBe(0);
    }finally{await ctx.close();}
  });

  await test.step("viewer read-only, wrong role/organization/invalid id never fetches private detail",async()=>{
    const observer:Subject={role:"performer",token:viewer.token,orgId:artist.orgId};
    const {ctx,page}=await make(observer,390);
    try{
      const detailReads:string[]=[];
      page.on("request",r=>{if(r.method()==="GET"&&new URL(r.url()).pathname.endsWith("/conversation"))detailReads.push(new URL(r.url()).pathname);});
      await page.goto(messagePath("performer",ids.artist));
      await expect(panel(page).getByText(customerText,{exact:true})).toBeVisible();
      await expect(panel(page).getByText("Только просмотр: отправка сообщений недоступна.")).toBeVisible();
      await expect(input(page)).toHaveCount(0);await shot(page,"viewer-preoffer-390");
      const count=detailReads.length;
      await page.goto(messagePath("performer","not-a-valid-id"));
      await expect(panel(page).getByText("Диалог недоступен в выбранном рабочем пространстве.")).toBeVisible();
      expect(detailReads).toHaveLength(count);
      await injectSession(page,viewer.token,venue.orgId);await page.goto(messagePath("venue",ids.artist));
      await expect(panel(page).getByText("Диалог недоступен в выбранном рабочем пространстве.")).toBeVisible();
      expect(detailReads).toHaveLength(count);
      await page.goto(messagePath("performer",ids.venue)); // right participant, wrong role
      await expect(panel(page).getByText("Диалог недоступен в выбранном рабочем пространстве.")).toBeVisible();
      expect(detailReads).toHaveLength(count);
      await injectSession(page,viewer.token,outsiderOrg.id);await page.goto(messagePath("customer",ids.artist));
      await expect(panel(page).getByText("Диалог недоступен в выбранном рабочем пространстве.")).toBeVisible();
      expect(detailReads).toHaveLength(count);
      await expect(panel(page).getByText(customerText,{exact:true})).toHaveCount(0);
      await expect(input(page)).toHaveCount(0);
    }finally{await ctx.close();}
  });

  await test.step("delayed real response from previous workspace cannot appear after switch",async()=>{
    const observer:Subject={role:"performer",token:viewer.token,orgId:artist.orgId};
    const {ctx,page}=await make(observer,390);
    let release:()=>void=()=>{};
    let loaded:()=>void=()=>{};
    const waitForRelease=new Promise<void>(resolve=>{release=resolve;});
    const fetched=new Promise<void>(resolve=>{loaded=resolve;});
    try{
      await page.route(API_BASE+endpoint(ids.artist),async route=>{
        if(route.request().method()!=="GET")return route.continue();
        const response=await route.fetch();expect(response.status()).toBe(200);loaded();
        await waitForRelease;await route.fulfill({response}).catch(()=>{});
      });
      await page.goto(messagePath("performer",ids.artist));await fetched;
      await expect(panel(page).getByRole("status")).toContainText("Загрузка диалога");
      await page.evaluate(org=>{localStorage.setItem("booker.org",org);window.dispatchEvent(new Event("storage"));},venue.orgId);
      await expect(panel(page).getByText("Рабочее пространство изменилось. Повторите загрузку диалога.")).toBeVisible();
      release();await page.waitForTimeout(250);
      await expect(panel(page).getByText(customerText,{exact:true})).toHaveCount(0);
      await expect(input(page)).toHaveCount(0);
    }finally{release();await ctx.close();}
  });

  await test.step("guest direct path never reads private endpoints",async()=>{
    const {ctx,page}=await make(null,390);
    try{
      let privateReads=0;
      page.on("request",r=>{if(/^\/(messages\/inbox|requests\/[^/]+\/conversation)$/.test(new URL(r.url()).pathname))privateReads++;});
      await page.goto(messagePath("customer",ids.artist));
      await expect(page.locator("#content").getByRole("link",{name:"Войти",exact:true})).toHaveAttribute("href",`/login?next=${encodeURIComponent(messagePath("customer",ids.artist))}`);
      expect(privateReads).toBe(0);await expect(input(page)).toHaveCount(0);
    }finally{await ctx.close();}
  });

  await test.step("offer attaches exact same conversation, real Deal Room opens unchanged history",async()=>{
    // An earlier ambiguous attempt must remain tied to the same conversation even
    // if the actual offer arrives before the user retries.
    const crossingText="E2E: согласуем последнюю деталь.";
    let offer!: {booking_id:string};
    const pendingTab=await make(artist,390);
    try {
      const page=pendingTab.page;
      await page.goto(messagePath("performer",ids.artist));
      await expect(input(page)).toBeVisible();
      const sentKeys:string[]=[],serverResults:{id:string;idempotent:boolean}[]=[];
      await page.route(API_BASE+`/requests/${ids.artist}/messages`,async route=>{
        const payload=route.request().postDataJSON();
        sentKeys.push(payload.idempotency_key);
        const response=await route.fetch();expect(response.status()).toBe(200);
        serverResults.push(await response.json());
        if(sentKeys.length===1)return route.fulfill({status:503,json:{detail:"synthetic lost ACK before offer"},headers:{"Access-Control-Allow-Origin":webOrigin}});
        return route.fulfill({response});
      });
      await input(page).fill(crossingText);
      const missing=page.waitForResponse(r=>r.url()===API_BASE+`/requests/${ids.artist}/messages`&&r.status()===503);
      await send(page).click();await missing;
      await expect(input(page)).toHaveValue(crossingText);
      offer=await postJson<{booking_id:string}>(request,`/requests/${ids.artist}/offers`,artist.token,{honorarium_rub:100000,slot_id:seed.artistSlotId},artist.orgId);
      const recovered=page.waitForResponse(r=>r.url()===API_BASE+`/requests/${ids.artist}/messages`&&r.status()===200);
      await panel(page).getByRole("button",{name:"Повторить отправку",exact:true}).click();await recovered;
      await expect(panel(page).getByRole("link",{name:"Открыть комнату сделки"})).toHaveAttribute("href",`/deals/${offer.booking_id}`);
      await expect(input(page)).toHaveCount(0);
      expect(sentKeys).toHaveLength(2);expect(sentKeys[0]).toBe(sentKeys[1]);
      expect(serverResults[1]).toEqual({id:serverResults[0].id,idempotent:true});
    } finally { await pendingTab.ctx.close(); }
    const after=await read(customer,ids.artist);
    expect(after.messages.filter(m=>m.body===crossingText)).toHaveLength(1);
    expect(after.conversation_id).toBe(beforeArtist.conversation_id);expect(after.booking_id).toBe(offer.booking_id);
    expect(after.messages.filter(m=>m.body===artistText)).toHaveLength(1);
    expect((await read(customer,ids.venue)).booking_id).toBeNull();
    const {ctx,page}=await make(customer,390);
    try{
      await page.goto(messagePath("customer",ids.artist));
      await expect(panel(page).getByText(artistText,{exact:true})).toBeVisible();
      await expect(input(page)).toHaveCount(0);
      const deal=panel(page).getByRole("link",{name:"Открыть комнату сделки"});
      await expect(deal).toHaveAttribute("href",`/deals/${offer.booking_id}`);
      await shot(page,"postoffer-same-conversation");
      await deal.click();
      await expect(page.getByTestId("deal-room-accents")).toBeVisible({timeout:20000});
      await page.getByRole("tab",{name:"Чат"}).click();
      await expect(page.locator(".msg.chat").filter({hasText:artistText})).toHaveCount(1);
      await expect(page.locator(".msg.chat").filter({hasText:customerText})).toHaveCount(1);
    }finally{await ctx.close();}
  });
});
