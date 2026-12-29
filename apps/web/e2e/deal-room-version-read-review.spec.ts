import {expect,test} from "@playwright/test";
import {API_BASE,getJson,injectSession,postJson,seedNegotiation} from "./helpers";
import {money} from "../lib/format";

type Quote={quote_id:string;honorarium_rub:number;total_rub:number;customer_ack:boolean;supplier_ack:boolean};
type Version=Quote&{id:string;is_active:boolean;is_accepted:boolean;terms?:string};
type Room={booking_id:string;role:string;workspace_kind:string;status:string;event_title:string;quote:Quote;active_offer_version_id:string;accepted_offer_version_id:string|null;renegotiation_pending:boolean;offer_versions:Version[];hold:{status:string;expires_at:string}|null;contract:{id:string;body:string;customer_signed:boolean;supplier_signed:boolean;effect:string}|null;payment:unknown;messages:{id:string;body:string}[]};
const projection=(room:Room)=>({booking_id:room.booking_id,status:room.status,quote:room.quote,active_offer_version_id:room.active_offer_version_id,accepted_offer_version_id:room.accepted_offer_version_id,renegotiation_pending:room.renegotiation_pending,offer_versions:room.offer_versions,hold:room.hold,contract:room.contract,payment:room.payment,messages:room.messages});

test("Deal Room actual version and document read review, both parties; injected read failure",async({browser,request,baseURL},info)=>{
  test.setTimeout(240_000);
  expect(process.env.BOOKER_RUNTIME_ENV).toBe("test");
  expect(process.env.BOOKER_DATABASE_URL).toMatch(/^sqlite:\/\/\/\/tmp\//);
  expect(process.env.BOOKER_UPLOAD_DIR).toMatch(/^\/tmp\//);
  expect(process.env.BOOKER_PAYMENT_PROVIDER).toBe("stub");
  expect(process.env.BOOKER_EMAIL_PROVIDER).toBe("disabled");
  expect([process.env.BOOKER_SMS_PROVIDER||"disabled",process.env.BOOKER_PUSH_PROVIDER||"disabled"]).toEqual(["disabled","disabled"]);
  const api=new URL(API_BASE),web=new URL(baseURL!);
  expect([api.hostname,web.hostname]).toEqual(["127.0.0.1","127.0.0.1"]);
  const start=new Date(Date.now()+45*86400000);
  const seed=await seedNegotiation(request,{terms:"Synthetic v1 review",honorariumRub:100000,slotStartsAt:start.toISOString(),slotEndsAt:new Date(start.getTime()+4*3600000).toISOString()});
  const parties=[{role:"customer",token:seed.customer.token,orgId:seed.customer.orgId},{role:"supplier",token:seed.owner.token,orgId:seed.owner.orgId}] as const;
  const path=`/deal-room/${seed.bookingId}`,url=`/deals/${seed.bookingId}`;
  const read=(party:typeof parties[number])=>getJson<Room>(request,path,party.token,party.orgId);
  const ack=(side:"customer"|"supplier",quoteId:string)=>{const party=parties.find(p=>p.role===side)!;return postJson(request,`/offers/${seed.offerId}/ack`,party.token,{side,quote_id:quoteId},party.orgId);};
  async function review(name:string,quoteId:string,customerAck:boolean,supplierAck:boolean,hold:boolean,contract:boolean){
    const before=await read(parties[0]);
    expect(before.quote).toMatchObject({quote_id:quoteId,customer_ack:customerAck,supplier_ack:supplierAck});
    expect(before.active_offer_version_id).toBe(quoteId);
    expect(before.accepted_offer_version_id).toBe(customerAck&&supplierAck?quoteId:null);
    expect(Boolean(before.hold)).toBe(hold);
    if(hold)expect(before.hold?.status).toBe("active");
    expect(Boolean(before.contract)).toBe(contract);
    if(contract)expect(before.contract).toMatchObject({customer_signed:false,supplier_signed:false,effect:"technical_draft_acknowledgement"});
    expect(before.payment).toBeNull();
    for(const party of parties){
      const receipt=await read(party);expect(receipt.role).toBe(party.role);expect(projection(receipt)).toEqual(projection(before));
      for(const width of (contract?[320,390,1440]:[390,1440])){
        const context=await browser.newContext({baseURL,viewport:{width,height:width===1440?900:844},serviceWorkers:"block",reducedMotion:"reduce",proxy:{server:"http://127.0.0.1:9",bypass:"127.0.0.1"}});
        try{
          let fail=false,failed=0;const writes:string[]=[];
          await context.route(/^https?:\/\//,route=>{
            const req=route.request(),u=new URL(req.url());
            if(![web.origin,api.origin].includes(u.origin))return route.abort();
            if(u.origin===api.origin&&!["GET","OPTIONS","HEAD"].includes(req.method())){if(u.pathname!=="/analytics/events")writes.push(`${req.method()} ${u.pathname}`);return route.abort();}
            // Contract setup may generate a technical code; never read delivery payloads.
            if(u.origin===api.origin&&u.pathname==="/notifications")return route.fulfill({status:200,headers:{"Access-Control-Allow-Origin":web.origin},json:{items:[]}});
            if(fail&&u.origin===api.origin&&u.pathname===path&&req.method()==="GET"){failed++;return route.fulfill({status:503,headers:{"Access-Control-Allow-Origin":web.origin},json:{detail:"injected read failure"}});}
            return route.continue();
          });
          const page=await context.newPage();await injectSession(page,party.token,party.orgId);await page.goto(url);
          await expect(page.getByRole("heading",{name:receipt.event_title,exact:true})).toBeVisible();
          const main=page.locator("main.deal-reference-page"),facts=main.getByRole("group",{name:"Текущее предложение"});
          await expect(facts.getByText(money(receipt.quote.total_rub),{exact:true})).toBeVisible();
          await expect(main.locator(".deal-head-meta")).toContainText(party.role==="customer"?"заказчик":"исполнитель");
          await expect(main.getByRole("list",{name:"Этапы сделки"}).getByRole("listitem")).toHaveCount(5);
          if(hold){await expect(facts.locator("time")).toHaveAttribute("datetime",receipt.hold!.expires_at);}
          else await expect(facts.locator("time")).toHaveCount(0);
          const save=async(suffix:string)=>{await page.evaluate(()=>document.fonts.ready);expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBe(width);await page.screenshot({path:info.outputPath(`${name}-${party.role}-${width}-${suffix}.png`),fullPage:true});};
          await save("summary");
          const terms=main.getByRole("tab",{name:"Условия"});await terms.focus();await page.keyboard.press("Enter");
          const panel=main.getByRole("tabpanel",{name:"Условия"});await expect(panel).toBeVisible();
          await expect(panel.locator(".timeline li[aria-current=true]")).toHaveCount(1);
          for(const version of receipt.offer_versions){
            const card=panel.getByRole("list",{name:"История версий условий"}).locator("li").filter({hasText:version.quote_id});
            await expect(card).toContainText(version.id===quoteId?"Текущая версия":"Прежняя версия");
            await expect(card).toContainText(money(version.total_rub));
            await expect(card).toContainText(`Заказчик: ${version.customer_ack?"подтвердил":"ожидается подтверждение"}`);
            await expect(card).toContainText(`Исполнитель: ${version.supplier_ack?"подтвердил":"ожидается подтверждение"}`);
            if(version.is_accepted)await expect(card).toContainText("Принята");
          }
          await save("terms");
          if(contract){
            await main.getByRole("tab",{name:"Документы"}).click();
            const documents=main.getByRole("tabpanel",{name:"Документы"});await expect(documents.locator("pre")).toBeVisible();
            expect(await documents.locator("pre").textContent()).toBe(receipt.contract!.body);
            await expect(documents.getByText(/Черновик условий.*черновик/)).toBeVisible();await save("unsigned-draft");
          }
          if(contract&&width===390){
            fail=true;await page.reload();await expect(page.getByRole("heading",{name:"Deal Room",exact:true})).toBeVisible();
            await expect(main).toHaveCount(0);await expect.poll(()=>failed).toBeGreaterThan(0);await expect(page.locator("main > p")).toContainText("Сервис временно недоступен");await save("injected-read503");
            fail=false;const recovered=page.waitForResponse(r=>r.url()===`${API_BASE}${path}`&&r.request().method()==="GET");await page.reload();expect((await recovered).status()).toBe(200);
            await expect(page.getByRole("heading",{name:receipt.event_title,exact:true})).toBeVisible();await save("actual-reload-recovered");
          }
          expect(writes).toEqual([]);
        }finally{await context.close();}
      }
      expect(projection(await read(party))).toEqual(projection(before));
    }
  }
  await ack("supplier",seed.quoteId);await ack("customer",seed.quoteId);
  await review("v1-both-ack",seed.quoteId,true,true,false,false);
  const v2=await postJson<{id:string;quote_id:string}>(request,`/offers/${seed.offerId}/versions`,seed.owner.token,{honorarium_rub:120000,terms:"Synthetic v2 review revised terms"},seed.owner.orgId);
  expect(v2.quote_id).not.toBe(seed.quoteId);
  await review("v2-no-ack",v2.quote_id,false,false,false,false);
  await ack("supplier",v2.quote_id);
  await review("v2-supplier-ack",v2.quote_id,false,true,false,false);
  await ack("customer",v2.quote_id);
  await postJson(request,`/bookings/${seed.bookingId}/hold`,seed.customer.token,{},seed.customer.orgId);
  await review("v2-held",v2.quote_id,true,true,true,false);
  await postJson(request,`/bookings/${seed.bookingId}/contract`,seed.customer.token,{},seed.customer.orgId);
  await review("v2-technical-draft",v2.quote_id,true,true,true,true);
});
