import test from "node:test";
import assert from "node:assert/strict";
import { projectEventEstimate } from "./eventEstimate";

const role = {id:"role", qty:1, required:true};
const otherRole = {id:"other", qty:2, required:true};
const estimate = (state: string, current: unknown = null, accepted: unknown = null, contracted: unknown = null) =>
 ({state,currency:"RUB",current_offer_rub:current,accepted_offer_rub:accepted,contracted_rub:contracted});
const row = (id: string, bookingStatus: string|null, evidence: unknown, requirementId: string|null = "role") =>
 ({id,status:bookingStatus ? "Negotiation" : "RequestSent",requirement_id:requirementId,booking_id:bookingStatus ? "booking-"+id : null,
   booking_status: bookingStatus, quote_id:bookingStatus ? "quote-"+id : undefined,estimate:evidence});
const input = (requests: unknown[], requirements: unknown[] = [role]) => ({status:"Negotiation",requirements,requests});

test("competing offers stay separate; accepted offer is not confirmed or combined",()=>{
 const value=projectEventEstimate(input([row("1","Negotiation",estimate("alternative",100)),row("2","DateHeld",estimate("accepted",200,200))],[role,otherRole]));
 assert.equal(value.kind,"known");
 if(value.kind!=="known") return;
 assert.equal(value.contractedSubtotalRub,null);
 assert.equal(value.alternativeCount,1);
 assert.equal(value.acceptedCount,1);
 assert.equal(value.unfilledPositions,3);
 assert.equal(value.rows.get("1")?.current_offer_rub,100);
});

test("confirmed historical accepted amount only; newer current and unknown separate",()=>{
 const value=projectEventEstimate(input([row("1","Confirmed",estimate("confirmed",999,100,100)),row("2","Confirmed",estimate("unknown",200,200), "other")],[role,otherRole]));
 assert.equal(value.kind,"known");
 if(value.kind!=="known") return;
 assert.equal(value.contractedSubtotalRub,100);
 assert.equal(value.confirmedCount,1);
 assert.equal(value.unfilledPositions,2);
 assert.equal(value.unknownCount,1);
 assert.equal(value.rows.get("1")?.current_offer_rub,999);
});

test("duplicate bookings/requests, overfilled confirmed role, foreign role and partial snapshot fail closed",()=>{
 const a=row("1","Confirmed",estimate("confirmed",100,100,100));
 const b=row("2","Confirmed",estimate("confirmed",200,200,200));
 for(const broken of [input([a,a]), input([a,{...b,booking_id:a.booking_id}]),input([a,b]),input([{...a,requirement_id:"foreign"}]),{status:"Draft",requirements:[role]}, {status:"Draft",requests:[a]}])
   assert.equal(projectEventEstimate(broken).kind,"unknown");
});

test("invalid amount, currency, contradictory role/state and missing fields never become zero",()=>{
 for(const evidence of [undefined,estimate("confirmed",100,100,101),estimate("confirmed",100,100,0),{...estimate("confirmed",100,100,100),currency:"USD"},estimate("alternative",0),estimate("accepted",100,200),estimate("confirmed",100,100,Number.MAX_SAFE_INTEGER+1)])
   assert.equal(projectEventEstimate(input([row("1","Confirmed",evidence)])).kind,"unknown");
 assert.equal(projectEventEstimate(input([row("1","Negotiation",estimate("confirmed",100,100,100))])).kind,"unknown");
 assert.equal(projectEventEstimate(input([{...row("1","Negotiation",estimate("alternative",100)),offer_total_rub:90000}])).kind,"unknown");
 const usdLegacy = projectEventEstimate(input([{...row("1","Negotiation",estimate("unknown")),offer_total_rub:90000}]));
 assert.equal(usdLegacy.kind,"known");
 if(usdLegacy.kind==="known") {
   assert.equal(usdLegacy.contractedSubtotalRub,null);
   assert.equal(usdLegacy.rows.get("1")?.current_offer_rub,null);
 }
});

test("no quote, cancellation and unassigned confirmation remain distinct",()=>{
 const v=projectEventEstimate(input([row("1",null,estimate("no_offer")),row("2","Cancelled",estimate("inactive")),row("3","Confirmed",estimate("confirmed",100,100,100),null)]));
 assert.equal(v.kind,"known");
 if(v.kind!=="known") return;
 assert.equal(v.contractedSubtotalRub,null);
 assert.equal(v.unknownCount,1);
 assert.equal(v.unfilledPositions,1);
 assert.equal(projectEventEstimate({...input([]),status:"Cancelled"}).kind,"inactive");
 assert.equal(projectEventEstimate(input([],[])).kind,"known");
});
