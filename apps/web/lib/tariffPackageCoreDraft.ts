import { readTariffPackage, type TariffPackageRead, type TariffPackageRole, type TariffPackageV1 } from "./tariffPackage";

export const tariffCoreUnits = [
  ["hour", "Час"], ["set", "Сет"], ["event", "Мероприятие"], ["day", "День"],
] as const;

export type TariffCoreDraft = {
  tariffUnit: string;
  durationMinutes: string;
  performers: string;
  sets: string;
  setupMinutes: string;
  hallId: string;
  guestLimit: string;
  rentalMinutes: string;
  accessMinutes: string;
};
type Result = { kind: "unchanged" } | { kind: "error"; message: string } | { kind: "ready"; value: TariffPackageV1 };
const numberFields = ["durationMinutes", "performers", "sets", "setupMinutes", "guestLimit", "rentalMinutes", "accessMinutes"] as const;

function savedValue(state: TariffPackageRead, role: TariffPackageRole): TariffPackageV1 | null | undefined {
  if (state.kind === "absent") return null;
  if (state.kind !== "saved") return undefined;
  const checked = readTariffPackage(state.value, role);
  return checked.kind === "saved" ? checked.value : undefined;
}

/** Only known absence or a currently readable package is an editable baseline. */
export function createTariffCoreDraft(state: TariffPackageRead, role: TariffPackageRole, hallIds?: ReadonlySet<string>): TariffCoreDraft | null {
  const value = savedValue(state, role);
  if (value === undefined || (value?.venue?.hall_id != null && !hallIds?.has(value.venue.hall_id))) return null;
  const display = (n: number | null | undefined) => n == null ? "" : String(n);
  return {
    tariffUnit: value?.tariff_unit ?? "",
    durationMinutes: display(value?.duration_minutes),
    performers: display(value?.artist?.performers),
    sets: display(value?.artist?.sets),
    setupMinutes: display(value?.artist?.setup_minutes),
    hallId: value?.venue?.hall_id ?? "",
    guestLimit: display(value?.venue?.guest_limit),
    rentalMinutes: display(value?.venue?.rental_minutes),
    accessMinutes: display(value?.venue?.access_minutes),
  };
}

function setOptional<T extends object, K extends keyof T>(value: T, key: K, next: T[K] | undefined) {
  if (next === undefined) delete value[key];
  else value[key] = next;
}

/** Replace explicit core changes only; preserve unrelated public lists verbatim.
 * Undefined/unchanged is never a request to clear the whole package.
 */
export function buildTariffCorePackage(state: TariffPackageRead, role: TariffPackageRole, draft: TariffCoreDraft, hallIds?: ReadonlySet<string>): Result {
  const before = createTariffCoreDraft(state, role, hallIds);
  if (!before) return { kind: "error", message: "Сначала обновите сохранённые сведения и список залов." };
  const wrongRole = role === "artist" ? ["hallId", "guestLimit", "rentalMinutes", "accessMinutes"] as const : ["performers", "sets", "setupMinutes"] as const;
  if (wrongRole.some(key => draft[key] !== "")) return { kind: "error", message: "Параметры не соответствуют типу тарифа." };
  if (draft.tariffUnit !== "" && !tariffCoreUnits.some(([value]) => value === draft.tariffUnit)) return { kind: "error", message: "Выберите единицу цены из списка." };
  if (draft.hallId !== "" && !hallIds?.has(draft.hallId)) return { kind: "error", message: "Выберите зал из актуального списка площадки." };
  if (numberFields.some(key => draft[key] !== "" && (!/^[1-9]\d*$/.test(draft[key]) || Number(draft[key]) > 2_147_483_647))) {
    return { kind: "error", message: "Числа должны быть целыми, от 1 до 2 147 483 647, или оставьте поле пустым." };
  }

  const changed = (key: keyof TariffCoreDraft) => draft[key] !== before[key];
  if (!(Object.keys(before) as (keyof TariffCoreDraft)[]).some(changed)) return { kind: "unchanged" };
  const next: TariffPackageV1 = { ...(savedValue(state, role) ?? {version: 1}) };
  const num = (key: typeof numberFields[number]) => draft[key] === "" ? undefined : Number(draft[key]);
  if (changed("tariffUnit")) setOptional(next, "tariff_unit", draft.tariffUnit === "" ? undefined : draft.tariffUnit as TariffPackageV1["tariff_unit"]);
  if (changed("durationMinutes")) setOptional(next, "duration_minutes", num("durationMinutes"));
  if (role === "artist" && (["performers", "sets", "setupMinutes"] as const).some(changed)) {
    const artist = { ...next.artist };
    if (changed("performers")) setOptional(artist, "performers", num("performers"));
    if (changed("sets")) setOptional(artist, "sets", num("sets"));
    if (changed("setupMinutes")) setOptional(artist, "setup_minutes", num("setupMinutes"));
    next.artist = artist;
  }
  if (role === "venue" && (["hallId", "guestLimit", "rentalMinutes", "accessMinutes"] as const).some(changed)) {
    const venue = { ...next.venue };
    if (changed("hallId")) setOptional(venue, "hall_id", draft.hallId || undefined);
    if (changed("guestLimit")) setOptional(venue, "guest_limit", num("guestLimit"));
    if (changed("rentalMinutes")) setOptional(venue, "rental_minutes", num("rentalMinutes"));
    if (changed("accessMinutes")) setOptional(venue, "access_minutes", num("accessMinutes"));
    next.venue = venue;
  }
  // Recheck the complete shape (including unchanged lists and byte limit); server is authoritative.
  return readTariffPackage(next, role).kind === "saved"
    ? { kind: "ready", value: next }
    : { kind: "error", message: "Проверьте параметры пакета." };
}
