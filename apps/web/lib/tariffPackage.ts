// Read-only V1 package shape; server validation and hall ownership remain authoritative.
// Free text is public supplier-entered content, not proof of privacy or fulfilment.
export type TariffPackageRole = "artist" | "venue";
const units = ["hour", "set", "event", "day"] as const;
const categories = ["sound", "light", "equipment", "setup", "travel", "catering", "hospitality", "cleaning", "security", "other"] as const;
const fulfilments = ["included", "customer_provides", "paid_extra", "on_request"] as const;
export type TariffPackageItem = {
  category: typeof categories[number];
  label: string;
  fulfilment: typeof fulfilments[number];
  quantity?: number | null;
  basis?: string | null;
  note?: string | null;
  extra_amount_rub?: number | null;
};
export type TariffPackageV1 = {
  version: 1;
  tariff_unit?: typeof units[number] | null;
  duration_minutes?: number | null;
  artist?: {performers?: number | null; sets?: number | null; setup_minutes?: number | null} | null;
  venue?: {hall_id?: string | null; guest_limit?: number | null; rental_minutes?: number | null; access_minutes?: number | null} | null;
  items?: TariffPackageItem[] | null;
  technical_rider_summary?: TariffPackageItem[] | null;
  hospitality_rider_summary?: TariffPackageItem[] | null;
};
export type TariffPackageRead =
  | {kind: "unknown"}
  | {kind: "absent"}
  | {kind: "invalid"}
  | {kind: "saved"; value: TariffPackageV1};

type JsonObject = Record<string,unknown>;
function objectWithKeys(value:unknown, keys: readonly string[]): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    && Object.getPrototypeOf(value) === Object.prototype
    && Object.keys(value).every(key => keys.includes(key));
}
function oneOf(values: readonly string[], value:unknown):boolean {
  return typeof value === "string" && values.includes(value);
}
function positiveInt(value:unknown):boolean {
  return typeof value === "number" && Number.isInteger(value) && value > 0 && value <= 2_147_483_647;
}
function optional(value:unknown, valid:(value:unknown)=>boolean):boolean {
  return value === undefined || value === null || valid(value);
}
function boundedText(value:unknown, max:number):boolean {
  // Saved data is canonical; do not silently trim or normalize a response.
  return typeof value === "string" && value.length > 0 && value === value.trim()
    && Array.from(value).length <= max;
}
function validRows(value:unknown):boolean {
  if (!Array.isArray(value) || value.length > 30) return false;
  const seen = new Set<string>();
  for (const item of value) {
    if (!objectWithKeys(item, ["category","label","fulfilment","quantity","basis","note","extra_amount_rub"])
      || !oneOf(categories,item.category) || !oneOf(fulfilments,item.fulfilment)
      || !boundedText(item.label,120) || !optional(item.quantity,positiveInt)
      || !optional(item.basis,v=>boundedText(v,64)) || !optional(item.note,v=>boundedText(v,500))
      || !optional(item.extra_amount_rub,positiveInt)) return false;
    if (item.extra_amount_rub != null && (item.fulfilment !== "paid_extra" || item.basis == null)) return false;
    // Conservative duplicate guard for canonical API responses; full Unicode casefold
    // and canonical write limits are checked by the server, not a client write validator.
    const key = JSON.stringify([item.category,(item.label as string).replace(/\s+/gu," ").toUpperCase().toLowerCase()]);
    if (seen.has(key)) return false;
    seen.add(key);
  }
  return true;
}
function validArtist(value:unknown):boolean {
  return objectWithKeys(value,["performers","sets","setup_minutes"])
    && [value.performers,value.sets,value.setup_minutes].every(v=>optional(v,positiveInt));
}
function validVenue(value:unknown):boolean {
  return objectWithKeys(value,["hall_id","guest_limit","rental_minutes","access_minutes"])
    && optional(value.hall_id,v=>boundedText(v,36))
    && [value.guest_limit,value.rental_minutes,value.access_minutes].every(v=>optional(v,positiveInt));
}

/** Pass the response field itself: omission is not permission to clear or edit.
 * Explicit null means known absence, not an omitted PATCH. This is never a serializer.
 */
export function readTariffPackage(value:unknown, role:TariffPackageRole):TariffPackageRead {
  if (role !== "artist" && role !== "venue") return {kind:"invalid"};
  if (value === undefined) return {kind:"unknown"};
  if (value === null) return {kind:"absent"};
  if (!objectWithKeys(value,["version","tariff_unit","duration_minutes","artist","venue","items","technical_rider_summary","hospitality_rider_summary"])
    || value.version !== 1
    || !optional(value.tariff_unit,v=>oneOf(units,v))
    || !optional(value.duration_minutes,positiveInt)
    || (role === "artist" ? value.venue != null || !optional(value.artist,validArtist)
      : value.artist != null || !optional(value.venue,validVenue))
    || ![value.items,value.technical_rider_summary,value.hospitality_rider_summary].every(v=>optional(v,validRows))
    || new TextEncoder().encode(JSON.stringify(value)).length > 16*1024) return {kind:"invalid"};
  return {kind:"saved",value:value as TariffPackageV1};
}

/** Optional-field completion only, not publication eligibility, quality or booking readiness.
 * Unknown/malformed reads have no score. Hall IDs must be from a confirmed, current same-venue read.
 */
export function tariffPackageCompleteness(value:unknown, role:TariffPackageRole, currentHallIds?:ReadonlySet<string>):
  {completed:number;total:8|9}|null {
  const state = readTariffPackage(value,role);
  const total = role === "artist" ? 8 : 9;
  if (state.kind === "unknown" || state.kind === "invalid") return null;
  if (state.kind === "absent") return {completed:0,total};
  const pkg = state.value;
  const specified = [
    pkg.tariff_unit != null, pkg.duration_minutes != null,
    Boolean(pkg.items?.length),Boolean(pkg.technical_rider_summary?.length),Boolean(pkg.hospitality_rider_summary?.length),
    ...(role === "artist"
      ? [pkg.artist?.performers != null,pkg.artist?.sets != null,pkg.artist?.setup_minutes != null]
      : [pkg.venue?.hall_id != null && currentHallIds?.has(pkg.venue.hall_id) === true,
        pkg.venue?.guest_limit != null,pkg.venue?.rental_minutes != null,pkg.venue?.access_minutes != null]),
  ];
  return {completed:specified.filter(Boolean).length,total};
}
