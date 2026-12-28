import { isConversationEntityId as validId } from "./requestConversation";

export type PreparationStage = "request_sent" | "offer_received" | "negotiation" | "date_held"
  | "awaiting_contract" | "awaiting_payment" | "confirmed" | "in_progress" | "completed"
  | "dispute" | "resolved" | "inactive" | "unknown";

type PreparationRequest = { id: string; stage: PreparationStage; bookingId: string | null };
type PreparationRole = {
  requirementId: string; categoryCode: string; label: string;
  needed: number; confirmed: number; requests: PreparationRequest[];
};
export type PreparationAction =
  | { kind: "none" | "retry_event" | "add_roles" | "review_requests" | "prepare_event_day" }
  | { kind: "find_supplier"; requirementId: string }
  | { kind: "review_deal"; bookingId: string; stage: PreparationStage }
  | { kind: "review_check_in_blocker"; bookingId: string }
  | { kind: "wait_for_offer"; requestId: string };

export type EventPreparation =
  | { kind: "unknown"; nextAction: { kind: "retry_event" } }
  | { kind: "terminal"; status: "Cancelled" | "Completed"; nextAction: { kind: "none" } }
  | {
      kind: "empty" | "incomplete" | "ready";
      roles: PreparationRole[]; requiredTotal: number; confirmedTotal: number;
      crewReady: boolean; checkInBlocked: boolean; unassignedCount: number;
      nextAction: PreparationAction;
    };

const statuses = new Set(["Draft", "RequestSent", "Negotiation", "DateHeld", "AwaitingContract",
  "AwaitingPayment", "Confirmed", "InProgress", "Completed", "Cancelled", "Declined", "Expired", "Dispute", "Resolved"]);
const inactive = new Set(["Cancelled", "Declined", "Expired"]);
const booked = new Set<PreparationStage>(["confirmed","in_progress","completed"]);
const actionable = new Set<PreparationStage>(["offer_received","negotiation","date_held","awaiting_contract","awaiting_payment","dispute","resolved"]);
const unknown = (): EventPreparation => ({kind:"unknown",nextAction:{kind:"retry_event"}});
const record = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const count = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
const status = (value: unknown): value is string => typeof value === "string" && statuses.has(value);

function requestStage(item: Record<string, unknown>): PreparationStage {
  if (inactive.has(String(item.status)) || inactive.has(String(item.booking_status))) return "inactive";
  if (item.booking_id) {
    switch (item.booking_status) {
      case "Negotiation": return validId(item.quote_id) ? "offer_received" : "negotiation";
      case "DateHeld": return "date_held";
      case "AwaitingContract": return "awaiting_contract";
      case "AwaitingPayment": return "awaiting_payment";
      case "Confirmed": return "confirmed";
      case "InProgress": return "in_progress";
      case "Completed": return "completed";
      case "Dispute": return "dispute";
      case "Resolved": return "resolved";
      default: return "unknown";
    }
  }
  if (validId(item.quote_id)) return "offer_received";
  return item.status === "RequestSent" ? "request_sent" : "unknown";
}

/**
 * Project only the authenticated event snapshot, not inferred catalog or chat activity.
 * Require agreement with server-required positions and payment readiness before reporting totals.
 * Missing, malformed, contradictory or duplicated facts are unknown, never a successful booking.
 */
export function projectEventPreparation(input: unknown): EventPreparation {
  if (!record(input) || !status(input.status)) return unknown();
  if (input.status === "Cancelled" || input.status === "Completed") {
    return {kind:"terminal",status:input.status,nextAction:{kind:"none"}};
  }
  const readiness = input.readiness;
  if (!Array.isArray(input.requirements) || !Array.isArray(input.requests) || !record(readiness)
    || !Array.isArray(readiness.positions) || !Array.isArray(readiness.payment_blockers)) return unknown();
  const roleIds = new Set<string>();
  const roles: PreparationRole[] = [];
  for (const role of input.requirements) {
    if (!record(role) || !validId(role.id) || roleIds.has(role.id)
      || typeof role.category_code !== "string" || !role.category_code
      || typeof role.role_label !== "string" || !role.role_label || typeof role.required !== "boolean"
      || !count(role.qty) || role.qty < 1) return unknown();
    roleIds.add(role.id);
    if (role.required) roles.push({requirementId:role.id,categoryCode:role.category_code,label:role.role_label,needed:role.qty,confirmed:0,requests:[]});
  }

  const requestIds = new Set<string>();
  const bookingIds = new Set<string>();
  const requestsByRole = new Map(roles.map(role => [role.requirementId, role]));
  let unassignedCount = 0;
  for (const item of input.requests) {
    if (!record(item) || !validId(item.id) || requestIds.has(item.id) || !status(item.status)
      || !(item.requirement_id === null || validId(item.requirement_id))
      || !(item.booking_id === null || validId(item.booking_id))
      || !(item.booking_status === null || status(item.booking_status))
      || Boolean(item.booking_id) !== Boolean(item.booking_status)
      || (item.quote_id !== undefined && item.quote_id !== null && !validId(item.quote_id))) return unknown();
    requestIds.add(item.id);
    if (item.booking_id) {
      if (bookingIds.has(item.booking_id)) return unknown();
      bookingIds.add(item.booking_id);
    }
    const projected = {id:item.id,stage:requestStage(item),bookingId:item.booking_id};
    if (projected.stage === "unknown") return unknown();
    const role = item.requirement_id ? requestsByRole.get(item.requirement_id) : undefined;
    if (role) role.requests.push(projected);
    else if (!item.requirement_id || !roleIds.has(item.requirement_id)) {
      if (projected.stage !== "inactive") unassignedCount++;
    }
  }

  const serverPositions = new Map<string, Record<string,unknown>>();
  for (const position of readiness.positions) {
    if (!record(position) || !validId(position.requirement_id) || serverPositions.has(position.requirement_id)) return unknown();
    serverPositions.set(position.requirement_id, position);
  }
  if (serverPositions.size !== roles.length) return unknown();
  let requiredTotal = 0, confirmedTotal = 0;
  for (const role of roles) {
    role.confirmed = Math.min(role.needed,role.requests.filter(item => booked.has(item.stage)).length);
    const server = serverPositions.get(role.requirementId);
    if (!server || server.required !== role.needed || server.ready !== role.confirmed || server.missing !== role.needed - role.confirmed) return unknown();
    requiredTotal += role.needed;
    confirmedTotal += role.confirmed;
  }
  if (!count(requiredTotal) || readiness.required_total !== requiredTotal || readiness.ready_total !== confirmedTotal
    || readiness.missing_total !== requiredTotal - confirmedTotal) return unknown();

  let firstBlocker: string | null = null;
  for (const blocker of readiness.payment_blockers) {
    if (!record(blocker) || !validId(blocker.booking_id) || !bookingIds.has(blocker.booking_id)
      || !record(blocker.obligation) || blocker.obligation.blocks_check_in !== true) return unknown();
    firstBlocker ??= blocker.booking_id;
  }
  const crewReady = requiredTotal > 0 && confirmedTotal === requiredTotal;
  const checkInBlocked = firstBlocker !== null;
  const kind = requiredTotal === 0 ? "empty" : crewReady && !checkInBlocked ? "ready" : "incomplete";
  if (readiness.state !== kind) return unknown();
  const openRoles = roles.filter(role => role.confirmed < role.needed);
  const allRequests = roles.flatMap(role => role.requests);
  const dispute = allRequests.find(r => r.stage === "dispute" && r.bookingId);
  const activeDeal = openRoles.flatMap(role => role.requests).find(r => actionable.has(r.stage) && r.bookingId);
  const missingRole = openRoles.find(role => role.requests.filter(r => r.stage !== "inactive" && r.stage !== "resolved").length < role.needed);
  const waiting = openRoles.flatMap(role => role.requests).find(r => r.stage === "request_sent");
  let nextAction: PreparationAction;
  if (dispute?.bookingId) nextAction = {kind:"review_deal",bookingId:dispute.bookingId,stage:dispute.stage};
  else if (firstBlocker) nextAction = {kind:"review_check_in_blocker",bookingId:firstBlocker};
  else if (activeDeal?.bookingId) nextAction = {kind:"review_deal",bookingId:activeDeal.bookingId,stage:activeDeal.stage};
  else if (missingRole) nextAction = {kind:"find_supplier",requirementId:missingRole.requirementId};
  else if (waiting) nextAction = {kind:"wait_for_offer",requestId:waiting.id};
  else if (unassignedCount > 0 || kind === "incomplete") nextAction = {kind:"review_requests"};
  else if (kind === "empty") nextAction = {kind:"add_roles"};
  else nextAction = {kind:"prepare_event_day"};
  return {kind,roles,requiredTotal,confirmedTotal,crewReady,checkInBlocked,unassignedCount,nextAction};
}
