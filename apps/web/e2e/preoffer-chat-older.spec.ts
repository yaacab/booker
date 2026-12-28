import { execFileSync } from "node:child_process";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { API_BASE, DEMO_ACCOUNTS, fetchMe, getJson, injectSession, login, postJson, seedRequestAwaitingOffer } from "./helpers";

type Inbox = { items: { request_id: string; conversation_id: string; viewer_org_id: string; booking_id: string | null; last_message: { body: string } | null }[] };

test("authorized older request opens via exact scoped inbox lookup, never an arbitrary private detail probe",async({browser,request,baseURL},info)=>{
  test.setTimeout(120_000);
  const db=process.env.BOOKER_DATABASE_URL||"",apiOrigin=new URL(API_BASE).origin,webOrigin=new URL(baseURL!).origin;
  if(process.env.BOOKER_RUNTIME_ENV!=="test"||process.env.BOOKER_ALLOW_DEMO_SEED!=="1"||
    process.env.BOOKER_PAYMENT_PROVIDER!=="stub"||process.env.BOOKER_EMAIL_PROVIDER!=="disabled"||
    !/^sqlite:\/\/\/\/tmp\/booker-extended-smoke-[a-zA-Z0-9_-]+\/app\.sqlite$/.test(db)||
    new URL(apiOrigin).hostname!=="127.0.0.1"||new URL(webOrigin).hostname!=="127.0.0.1"||
    new URL(apiOrigin).port==="8000")throw new Error("Older-chat fixture requires the dedicated guarded extended synthetic SQLite");

  const seed=await seedRequestAwaitingOffer(request);
  const oldBody="E2E более ранний диалог, не потерянный после 50 новых.";
  await postJson(request,`/requests/${seed.requestId}/messages`,seed.customerToken,{body:oldBody,idempotency_key:"older-chat-original"},seed.customerOrgId);
  const old=(await getJson<Inbox>(request,"/messages/inbox",seed.customerToken,seed.customerOrgId)).items.find(item=>item.request_id===seed.requestId)!;
  expect(old?.conversation_id).toBeTruthy();expect(old.booking_id).toBeNull();

  // Creation rate limits are intentionally low. For this isolated test only,
  // seed newer rows in the same real local DB without weakening any API limit
  // or creating bookings, providers, notifications, or external actions.
  const apiDir=path.resolve(__dirname,"../../api");
  const python=process.env.BOOKER_E2E_PYTHON??path.join(apiDir,".venv/bin/python");
  execFileSync(python,["-c",`
import os, sys
from pathlib import Path
from datetime import timedelta
from booker_api.config import settings
from booker_api.db import SessionLocal
from booker_api.models import Event, Request, Conversation, Message
from booker_api.security import now
db_path=Path(os.environ["BOOKER_DATABASE_URL"].removeprefix("sqlite:///"))
assert db_path.resolve(strict=True)==db_path and db_path.parent.parent==Path("/tmp")
assert db_path.parent.name.startswith("booker-extended-smoke-") and db_path.name=="app.sqlite"
assert settings.runtime_env=="test" and os.environ.get("BOOKER_ALLOW_DEMO_SEED")=="1"
assert settings.payment_provider=="stub" and settings.email_provider=="disabled"
assert settings.sms_provider=="disabled" and settings.push_provider=="disabled"
old_id,expected_customer,expected_supplier=sys.argv[1:4]
with SessionLocal() as db:
    original=db.get(Request,old_id)
    event=db.get(Event,original.event_id)
    conv=db.query(Conversation).filter_by(request_id=old_id).one()
    assert original.status=="RequestSent" and conv.booking_id is None
    assert conv.customer_org_id==expected_customer and conv.supplier_org_id==expected_supplier
    assert event.organization_id==expected_customer and original.supplier_org_id==expected_supplier
    for i in range(51):
        newer_event=Event(organization_id=event.organization_id,title=f"E2E later thread {i:02}",city=event.city,event_date=event.event_date,status=event.status)
        db.add(newer_event); db.flush()
        req=Request(event_id=newer_event.id,resource_type=original.resource_type,resource_id=original.resource_id,supplier_org_id=original.supplier_org_id,status="RequestSent")
        db.add(req); db.flush()
        thread=Conversation(request_id=req.id,customer_org_id=conv.customer_org_id,supplier_org_id=conv.supplier_org_id,customer_name_snapshot=conv.customer_name_snapshot,supplier_name_snapshot=conv.supplier_name_snapshot)
        db.add(thread); db.flush()
        ts=now()+timedelta(seconds=i+1)
        db.add(Message(conversation_id=thread.id,kind="system",body=f"E2E later dialogue {i:02}",created_at=ts,received_at=ts))
    db.commit()
`,seed.requestId,seed.customerOrgId,seed.artistOrgId],{cwd:apiDir,env:process.env,stdio:"pipe"});
  const ordinary=(await getJson<Inbox>(request,"/messages/inbox",seed.customerToken,seed.customerOrgId)).items;
  expect(ordinary).toHaveLength(50);expect(ordinary.some(item=>item.request_id===seed.requestId)).toBe(false);
  const exact=(await getJson<Inbox>(request,`/messages/inbox?request_id=${encodeURIComponent(seed.requestId)}`,seed.customerToken,seed.customerOrgId)).items;
  expect(exact).toHaveLength(1);expect(exact[0].conversation_id).toBe(old.conversation_id);
  expect(exact[0].last_message?.body).toBe(oldBody);

  const make=async(token:string,orgId:string)=>{
    const ctx=await browser.newContext({baseURL,viewport:{width:390,height:844},reducedMotion:"reduce",serviceWorkers:"block",proxy:{server:"http://127.0.0.1:9",bypass:"127.0.0.1"}});
    await ctx.route(url=>url.protocol==="http:"||url.protocol==="https:",route=>{
      const u=new URL(route.request().url());return [apiOrigin,webOrigin].includes(u.origin)?route.continue():route.abort();
    });
    const page=await ctx.newPage();await injectSession(page,token,orgId);
    const inboxLookups:(string|null)[]=[],details:string[]=[],writes:string[]=[];
    page.on("request",r=>{
      const u=new URL(r.url());
      if(u.origin!==apiOrigin)return;
      if(r.method()==="GET"&&u.pathname==="/messages/inbox")inboxLookups.push(u.searchParams.get("request_id"));
      if(r.method()==="GET"&&u.pathname.endsWith("/conversation"))details.push(u.pathname);
      if(r.method()==="POST"&&/^\/(requests|bookings|conversations)(\/|$)/.test(u.pathname))writes.push(u.pathname);
    });
    return {ctx,page,inboxLookups,details,writes};
  };
  const selected=`/cabinet/customer/messages?request=${seed.requestId}`;
  const owner=await make(seed.customerToken,seed.customerOrgId);
  try{
    // A real authorized customer event points to this older request even though
    // it cannot exist on the ordinary recent-50 inbox.
    await owner.page.goto(`/events/${seed.eventId}`);
    const action=owner.page.getByRole("link",{name:"Открыть диалог",exact:true}).and(owner.page.locator(`[href="${selected}"]`)).first();
    await expect(action).toBeVisible();await action.click();
    const panel=owner.page.getByTestId("request-conversation");
    await expect(panel.getByText(oldBody,{exact:true})).toBeVisible();
    expect(owner.inboxLookups.length).toBeGreaterThan(0);
    expect(new Set(owner.inboxLookups)).toEqual(new Set([seed.requestId]));
    expect(owner.details.length).toBeGreaterThan(0);
    expect(new Set(owner.details)).toEqual(new Set([`/requests/${seed.requestId}/conversation`]));
    const detailCount=owner.details.length;
    expect(owner.writes).toEqual([]);
    expect(await owner.page.evaluate(()=>document.documentElement.scrollWidth)).toBe(390);
    await owner.page.screenshot({path:info.outputPath("older-authorized-390.png")});
    console.log(JSON.stringify({ordinaryInbox:ordinary.length,oldAbsentFromOrdinary:true,exactRows:exact.length,matchingScopedLookups:owner.inboxLookups.length,detailReads:owner.details.length}));
    // Unknown IDs are checked only through the explicit scope-filtered inbox.
    await owner.page.goto("/cabinet/customer/messages?request=nonexistent-request");
    await expect(panel.getByText("Диалог недоступен в выбранном рабочем пространстве.")).toBeVisible();
    expect(owner.inboxLookups.at(-1)).toBe("nonexistent-request");
    expect(owner.details).toHaveLength(detailCount);
    await expect(panel.getByText(oldBody,{exact:true})).toHaveCount(0);
  }finally{await owner.ctx.close();}

  const guest=await login(request,DEMO_ACCOUNTS.customer);
  const foreignOrg=(await fetchMe(request,guest.token)).organizations.find(o=>o.kind==="customer")!;
  expect(foreignOrg.id).not.toBe(seed.customerOrgId);
  expect((await getJson<Inbox>(request,`/messages/inbox?request_id=${seed.requestId}`,guest.token,foreignOrg.id)).items).toEqual([]);
  const foreign=await make(guest.token,foreignOrg.id);
  try{
    await foreign.page.goto(selected);
    await expect(foreign.page.getByTestId("request-conversation").getByText("Диалог недоступен в выбранном рабочем пространстве.")).toBeVisible();
    expect(foreign.inboxLookups.length).toBeGreaterThan(0);
    expect(new Set(foreign.inboxLookups)).toEqual(new Set([seed.requestId]));
    expect(foreign.details).toEqual([]);expect(foreign.writes).toEqual([]);
    await expect(foreign.page.getByText(oldBody,{exact:true})).toHaveCount(0);
    await expect(foreign.page.getByRole("textbox",{name:"Сообщение"})).toHaveCount(0);
    console.log(JSON.stringify({foreignExactEmpty:true,foreignDetailReads:foreign.details.length,foreignWrites:foreign.writes.length}));
  }finally{await foreign.ctx.close();}
  expect((await getJson<Inbox>(request,"/messages/inbox",seed.customerToken,seed.customerOrgId)).items).toHaveLength(50);
});
