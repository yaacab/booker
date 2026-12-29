import { isConversationEntityId as validId } from "./requestConversation";

type State = "no_offer" | "alternative" | "accepted" | "confirmed" | "unknown" | "inactive";
export type EstimateEvidence = {
  state: State;
  currency: "RUB";
  current_offer_rub: number | null;
  accepted_offer_rub: number | null;
  contracted_rub: number | null;
};
export type EventEstimate =
 | { kind: "unknown" | "inactive" }
 | { kind: "known"; rows: Map<string, EstimateEvidence>; contractedSubtotalRub: number | null;
     confirmedCount: number; alternativeCount: number; acceptedCount: number; unknownCount: number; unfilledPositions: number };

const record = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const positive = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v > 0;
const amount = (v: unknown): v is number | null => v === null || positive(v);
const inactive = new Set(["Cancelled", "Declined", "Expired"]);
const booked = new Set(["Confirmed", "InProgress", "Completed"]);
const pending = new Set(["Negotiation", "DateHeld", "AwaitingContract", "AwaitingPayment"]);
const statuses = new Set(["Draft","RequestSent",...inactive,...booked,...pending,"Dispute","Resolved"]);
const isStatus = (v: unknown): v is string => typeof v === "string" && statuses.has(v);

function readEvidence(item: Record<string, unknown>): EstimateEvidence | null {
  const e = item.estimate;
  if (!record(e) || e.currency !== "RUB" || !amount(e.current_offer_rub)
      || !amount(e.accepted_offer_rub) || !amount(e.contracted_rub)) return null;
  const current = e.current_offer_rub, accepted = e.accepted_offer_rub, contracted = e.contracted_rub;
  const status = String(item.status), booking = String(item.booking_status);
  const closed = inactive.has(status) || inactive.has(booking);
  if (current !== null && (!validId(item.quote_id) ||
      (item.offer_total_rub !== undefined && item.offer_total_rub !== current))) return null;
  let valid = false;
  switch (e.state) {
    case "inactive": valid = closed && current === null && accepted === null && contracted === null; break;
    case "no_offer": valid = !closed && ["Draft","RequestSent"].includes(status) && item.booking_id === null
      && item.quote_id == null && current === null && accepted === null && contracted === null; break;
    case "alternative": valid = !closed && booking === "Negotiation" && current !== null && accepted === null && contracted === null; break;
    case "accepted": valid = !closed && pending.has(booking) && current !== null && accepted === current && contracted === null; break;
    case "confirmed": valid = !closed && booked.has(booking) && accepted !== null && contracted === accepted; break;
    case "unknown": valid = !closed && contracted === null; break;
  }
  return valid ? e as EstimateEvidence : null;
}

/** Only server evidence scoped to this event. Never infer quote from catalog,
 * legacy amount, a booking status alone, or competing offers for one position. */
export function projectEventEstimate(input: unknown): EventEstimate {
  const unknown = (): EventEstimate => ({ kind: "unknown" });
  if (!record(input) || !isStatus(input.status)) return unknown();
  if (inactive.has(input.status)) return { kind: "inactive" };
  if (!Array.isArray(input.requirements) || !Array.isArray(input.requests)) return unknown();
  const roles = new Map<string,{ qty: number; required: boolean; confirmed: number }>();
  for (const role of input.requirements) {
    if (!record(role) || !validId(role.id) || roles.has(role.id) || !positive(role.qty) || typeof role.required !== "boolean") return unknown();
    roles.set(role.id, {qty:role.qty, required:role.required, confirmed:0});
  }
  const rows = new Map<string, EstimateEvidence>(), bookingIds = new Set<string>();
  let subtotal = 0, confirmedCount = 0, alternativeCount = 0, acceptedCount = 0, unknownCount = 0;
  for (const item of input.requests) {
    if (!record(item) || !validId(item.id) || rows.has(item.id) || !isStatus(item.status)
      || !(item.requirement_id === null || (validId(item.requirement_id) && roles.has(item.requirement_id)))
      || !(item.booking_id === null || validId(item.booking_id))
      || !(item.booking_status === null || isStatus(item.booking_status))
      || Boolean(item.booking_id) !== Boolean(item.booking_status)
      || (item.quote_id != null && !validId(item.quote_id))) return unknown();
    if (item.booking_id) {
      if (bookingIds.has(item.booking_id)) return unknown();
      bookingIds.add(item.booking_id);
    }
    const e = readEvidence(item);
    if (!e) return unknown();
    rows.set(item.id,e);
    if (e.state === "alternative") alternativeCount++;
    if (e.state === "accepted") acceptedCount++;
    if (e.state === "unknown") unknownCount++;
    if (e.state === "confirmed" && e.contracted_rub !== null) {
      const role = item.requirement_id ? roles.get(item.requirement_id) : undefined;
      if (!role) { unknownCount++; continue; }
      if (++role.confirmed > role.qty) return unknown();
      subtotal += e.contracted_rub;
      if (!Number.isSafeInteger(subtotal)) return unknown();
      confirmedCount++;
    }
  }
  const unfilledPositions = [...roles.values()].reduce((sum, role) => sum + (role.required ? role.qty-role.confirmed : 0), 0);
  if (!Number.isSafeInteger(unfilledPositions)) return unknown();
  return { kind:"known", rows, contractedSubtotalRub: confirmedCount ? subtotal : null,
    confirmedCount, alternativeCount, acceptedCount, unknownCount, unfilledPositions };
}
