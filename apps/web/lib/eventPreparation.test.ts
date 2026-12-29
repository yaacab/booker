import test from "node:test";
import assert from "node:assert/strict";
import { projectEventPreparation } from "./eventPreparation";

const requirement = (id = "dj", qty = 2, required = true) => ({ id, category_code: "dj", role_label: "DJ", qty, required });
const request = (id: string, status = "RequestSent", booking_status: string | null = null, requirement_id: string | null = "dj", quote = false) => ({
  id, status, booking_id: booking_status ? `booking-${id}` : null, booking_status, requirement_id, ...(quote ? { quote_id: `quote-${id}` } : {})
});
const event = (requests: unknown[] = [], ready = 0, blockers: unknown[] = [], qty = 2) => ({
  status: "Negotiation",
  requirements: [requirement("dj", qty)],
  requests,
  readiness: {
    state: ready === qty && blockers.length === 0 ? "ready" : "incomplete",
    required_total: qty, ready_total: ready, missing_total: qty - ready,
    positions: [{ requirement_id: "dj", required: qty, ready, missing: qty - ready }],
    payment_blockers: blockers
  }
});

test("incomplete or contradictory snapshots never claim readiness", () => {
  for (const data of [
    {}, { ...event(), requirements: undefined }, { ...event(), requests: undefined },
    { ...event(), readiness: undefined }, event([request("a", "Confirmed", null)], 2),
    event([request("a", "Negotiation", "DateHeld", "dj", true)], 1),
    event([{ ...request("a", "Negotiation", "Confirmed"), booking_id: "../bad" }], 1),
    event([request("a", "Negotiation", "Unknown")]),
    event([request("same"), request("same")]),
    { ...event(), readiness: { ...event().readiness, payment_blockers: undefined } }
  ]) assert.equal(projectEventPreparation(data).kind, "unknown");
});

test("request and pending offer/hold do not count as confirmation, exact roles only", () => {
  const view = projectEventPreparation(event([
    request("a"),
    request("b", "Negotiation", "Negotiation","dj",true),
    request("c", "Negotiation", "DateHeld","dj", true),
    request("loose", "Negotiation", "Confirmed", null, true)
  ]));
  assert.equal(view.kind, "incomplete");
  if (view.kind !== "incomplete") return;
  assert.equal(view.roles[0].confirmed, 0);
  assert.deepEqual(view.roles[0].requests.map(r => [r.id, r.stage]), [["a","request_sent"],["b","offer_received"],["c","date_held"]]);
  assert.equal(view.unassignedCount, 1);
  assert.deepEqual(view.nextAction, { kind:"review_deal", bookingId:"booking-b", stage:"offer_received" });
});

test("exact quantities, active versus inactive and readiness with separate payment blockers", () => {
  const rows = [request("a","Negotiation","Confirmed","dj",true), request("b","Negotiation","InProgress","dj",true), request("c","Cancelled","Confirmed","dj",true), request("d","Negotiation","Completed","dj",true)];
  const view = projectEventPreparation(event(rows,2));
  assert.equal(view.kind,"ready");
  if (view.kind !== "ready") return;
  assert.equal(view.roles[0].confirmed,2);
  assert.equal(view.roles[0].requests[2].stage,"inactive");
  assert.deepEqual(view.nextAction,{kind:"prepare_event_day"});
  const blocked = projectEventPreparation(event(rows,2,[{ booking_id:"booking-a", obligation:{kind:"schedule_review",effective_state:"review_required",blocks_check_in:true} }]));
  assert.equal(blocked.kind,"incomplete");
  if (blocked.kind !== "incomplete") return;
  assert.equal(blocked.crewReady,true);
  assert.equal(blocked.checkInBlocked,true);
  assert.deepEqual(blocked.nextAction,{kind:"review_check_in_blocker",bookingId:"booking-a"});
});

test("cancelled and expired booking do not suppress a missing role", () => {
  const view = projectEventPreparation(event([request("a","Negotiation","Expired","dj",true),request("b","Declined",null)],0));
  assert.equal(view.kind,"incomplete");
  if (view.kind !== "incomplete") return;
  assert.equal(view.roles[0].confirmed,0);
  assert.deepEqual(view.nextAction,{kind:"find_supplier",requirementId:"dj"});
});

test("terminal event overrides preparation and truly empty differs from partial", () => {
  assert.deepEqual(projectEventPreparation({status:"Cancelled"}),{kind:"terminal",status:"Cancelled",nextAction:{kind:"none"}});
  assert.deepEqual(projectEventPreparation({status:"Completed"}),{kind:"terminal",status:"Completed",nextAction:{kind:"none"}});
  assert.equal(projectEventPreparation({status:"Draft",requirements:[],requests:[],readiness:{state:"empty",required_total:0,ready_total:0,missing_total:0,positions:[],payment_blockers:[]}}).kind,"empty");
});

test("optional roles never enter required totals, invalid duplicate booking identity fails closed", () => {
  const base = event([request("a","Negotiation","Confirmed","dj",true)],1,[],1);
  const optional = { ...base, requirements: [...base.requirements,requirement("opt",3,false)], requests: [...base.requests,request("optional","RequestSent",null,"opt")] };
  const view = projectEventPreparation(optional);
  assert.equal(view.kind,"ready");
  if (view.kind !== "ready") return;
  assert.equal(view.roles.length,1);
  assert.equal(view.unassignedCount,0);
  assert.equal(projectEventPreparation({...base,requests:[...base.requests,{...request("b","Negotiation","Confirmed"),booking_id:"booking-a"}]}).kind,"unknown");
});
