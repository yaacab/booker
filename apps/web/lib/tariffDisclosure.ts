import { readTariffPackage, tariffPackageCompleteness, type TariffPackageRole, type TariffPackageV1 } from "./tariffPackage";

export type TariffDisclosureScope = { tariffKey: string; role: TariffPackageRole; profileId: string; tariffId: string };
export type DisclosureHall = { id: string; name: string; capacity?: number };
export type TariffDisclosureSnapshot = {
  scope: TariffDisclosureScope;
  value: unknown;
  confirmedHalls?: readonly DisclosureHall[];
};
export type TariffDisclosureRead =
  | { kind: "unknown" | "invalid" | "unavailable" }
  | { kind: "ready"; enabled: boolean; preview: { id: string; title: string; honorarium_rub: number; public_package: TariffPackageV1 };
      digest: string; revision: string | null; hall?: DisclosureHall };
export type TariffDisclosureRequest =
  | { enabled: false }
  | { enabled: true; expected_preview_digest: string; expected_revision: string | null };

function exactObject(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype
    && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
}
const revisionPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const digestPattern = /^[0-9a-f]{64}$/;
const validIdentity = (value: string) => typeof value === "string" && value.length > 0 && value.length <= 36 && value === value.trim();

export function sameDisclosureScope(a: TariffDisclosureScope, b: TariffDisclosureScope): boolean {
  return a.tariffKey === b.tariffKey && a.role === b.role && a.profileId === b.profileId && a.tariffId === b.tariffId;
}

export function disclosureSnapshotSignature(snapshot: TariffDisclosureSnapshot): string {
  try { return JSON.stringify([snapshot.scope, snapshot.value, snapshot.confirmedHalls]); }
  catch { return "invalid"; }
}

/** Private GET shape only. A digest is an opaque server binding, not proof of consent or public visibility. */
export function readTariffDisclosure(value: unknown, scope: TariffDisclosureScope, halls?: readonly DisclosureHall[]): TariffDisclosureRead {
  if (value === undefined) return { kind: "unknown" };
  try {
    if ((scope.role !== "artist" && scope.role !== "venue") || !validIdentity(scope.profileId) || !validIdentity(scope.tariffId)
      || !scope.tariffKey || !exactObject(value, ["enabled", "preview", "preview_digest", "revision"])
      || typeof value.enabled !== "boolean" || (value.revision !== null && (typeof value.revision !== "string" || !revisionPattern.test(value.revision))))
      return { kind: "invalid" };
    if (value.preview === null) {
      return value.enabled === false && value.preview_digest === null ? { kind: "unavailable" } : { kind: "invalid" };
    }
    if (typeof value.preview_digest !== "string" || !digestPattern.test(value.preview_digest) || value.enabled && value.revision === null
      || !exactObject(value.preview, ["id", "title", "honorarium_rub", "public_package"])) return { kind: "invalid" };
    const preview = value.preview;
    if (preview.id !== scope.tariffId || typeof preview.title !== "string" || !preview.title.trim() || Array.from(preview.title).length > 255
      || typeof preview.honorarium_rub !== "number" || !Number.isInteger(preview.honorarium_rub) || preview.honorarium_rub < 1 || preview.honorarium_rub > 2_147_483_647)
      return { kind: "invalid" };
    const packageRead = readTariffPackage(preview.public_package, scope.role);
    if (packageRead.kind !== "saved") return { kind: "invalid" };
    const hallId = packageRead.value.venue?.hall_id;
    const hall = hallId == null ? undefined : halls?.find(item => item.id === hallId);
    if (hallId != null && (!hall || typeof hall.name !== "string" || !hall.name.trim() || halls?.filter(item => item.id === hallId).length !== 1))
      return { kind: "invalid" };
    const complete = tariffPackageCompleteness(packageRead.value, scope.role, hall ? new Set([hall.id]) : undefined);
    if (!complete?.completed) return { kind: "invalid" };
    return { kind: "ready", enabled: value.enabled, digest: value.preview_digest, revision: value.revision,
      preview: { id: scope.tariffId, title: preview.title, honorarium_rub: preview.honorarium_rub, public_package: packageRead.value }, ...(hall ? { hall } : {}) };
  } catch { return { kind: "invalid" }; }
}

export function consentRequest(state: TariffDisclosureRead, enabled: boolean): TariffDisclosureRequest | null {
  if (state.kind !== "ready" || enabled === state.enabled) return null;
  return enabled ? { enabled: true, expected_preview_digest: state.digest, expected_revision: state.revision } : { enabled: false };
}
