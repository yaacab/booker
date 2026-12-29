import { api, getActiveOrg, getToken } from "@/lib/api";
import { categoryLabel } from "@/lib/copy";
import { formatDay, initials, moscowToday } from "@/lib/format";
import type {
  AvailabilityState,
  BudgetHint,
  EventStudioDraft,
  TalentItem,
  VenueItem,
} from "./types";
import { EMPTY_DRAFT } from "./types";

const DRAFT_KEY = "booker.eventStudioMapDraft";

export const EVENT_STUDIO_DRAFT_STORAGE_KEY = DRAFT_KEY;
const IDEMPOTENCY_KEY = "booker.eventStudioSubmitKey";
export const LEGACY_SUBMISSION_REVIEW_MESSAGE = "Не удалось подтвердить предыдущую отправку. Проверьте свои события в обычном профиле браузера, прежде чем создавать новое.";

// Old shortcut and ordinary submits once shared these tab-scoped keys. Never
// infer their provenance, expose a cached event ID, migrate or erase them.
export function legacySubmissionNeedsReview(): boolean {
  if (typeof window === "undefined") return false;
  try {
    if (!sessionStorage.getItem("booker.demo.token")) return false;
    return ["pending", "result", "complete"].some(suffix => Boolean(sessionStorage.getItem(`${IDEMPOTENCY_KEY}:${suffix}`)));
  } catch {
    // Cannot safely inspect outstanding submission state.
    return true;
  }
}

// These three aliases are dead after gateway retirement. Leaving an
// unambiguous old marker behind would misclassify the next real submission.
// Never alter old drafts or any submit metadata, and never retire aliases
// when there is an ambiguous earlier submission to review.
export function prepareOrdinaryDraftSession(): boolean {
  if (typeof window === "undefined") return true;
  if (legacySubmissionNeedsReview()) return false;
  try {
    if (sessionStorage.getItem("booker.demo.token")) {
      sessionStorage.removeItem("booker.demo.org");
      sessionStorage.removeItem("booker.demo.admin");
      sessionStorage.removeItem("booker.demo.token");
    }
    return true;
  } catch { return false; }
}

type CatalogItem = {
  media_url?: string;
  cover_photo?: { url?: string };
  id: string;
  name: string;
  city: string;
  category: string;
  verified?: boolean;
  open_slots?: number;
  next_open_at?: string | null;
  calendar_status?: "open" | "unfilled";
  tariffs?: { honorarium_rub: number }[];
  availability_mode?: string;
  district?: string;
  address?: string;
  metro?: string;
  matching_halls?: { id: string; name: string; capacity?: number | null }[];
};

type CatalogResponse = {
  items: CatalogItem[];
  venues: CatalogItem[];
};

const TONE_BY_CATEGORY: Record<string, string> = {
  host: "emerald",
  dj: "graphite",
  photo: "gold",
  decor: "rose",
  cover: "emerald",
  makeup: "rose",
};

function minHonorarium(tariffs?: { honorarium_rub: number }[]): number | null {
  if (!tariffs?.length) return null;
  return Math.min(...tariffs.map((t) => t.honorarium_rub));
}

function availabilityOf(item: CatalogItem, date?: string): { state: AvailabilityState; label: string } {
  const slots = item.open_slots ?? 0;
  if (item.calendar_status === "unfilled") return { state: "on_request", label: "● Календарь не заполнен" };
  if (slots > 0 && item.verified) {
    const day = date ? formatDay(`${date}T12:00:00+03:00`) : "на дату";
    return { state: "available", label: `Свободен: ${day.split(",")[0]}` };
  }
  if (slots > 0 && !item.verified) {
    return { state: "tentative", label: "● Нужно уточнить слот" };
  }
  if (item.next_open_at) {
    return { state: "busy", label: "● Занят на выбранную дату" };
  }
  return { state: "on_request", label: "● По запросу" };
}

function catalogDateParam(date: string): string | undefined {
  if (!date) return undefined;
  return `${date}T00:00:00+03:00`;
}

export function mapCatalogTalent(item: CatalogItem, date?: string): TalentItem {
  const avail = availabilityOf(item, date);
  return {
    mediaUrl: item.cover_photo?.url || item.media_url,
    id: item.id,
    name: item.name,
    categoryCode: item.category,
    roleLabel: categoryLabel(item.category) || item.category,
    honorariumFrom: minHonorarium(item.tariffs),
    verified: Boolean(item.verified),
    availability: avail.state,
    availabilityLabel: avail.label,
    confirmedAt: item.next_open_at ?? null,
    initials: initials(item.name),
    tone: TONE_BY_CATEGORY[item.category] || "emerald",
  };
}

export function mapCatalogVenue(item: CatalogItem): VenueItem {
  const synthetic = item.availability_mode === "synthetic";
  return {
    mediaUrl: item.cover_photo?.url || item.media_url,
    id: item.id,
    name: item.name,
    city: item.city,
    district: item.district, address: item.address, metro: item.metro,
    honorariumFrom: minHonorarium(item.tariffs),
    availabilityLabel: synthetic ? "Календарь ориентировочный" : undefined,
    halls: item.matching_halls?.map((h) => ({ id: h.id, name: h.name, capacity: h.capacity ?? null })),
  };
}

export async function loadCatalog(
  city: string,
  date: string,
  category?: string,
  signal?: AbortSignal,
): Promise<CatalogResponse> {
  const params = new URLSearchParams({ city });
  const iso = catalogDateParam(date);
  if (iso) params.set("date", iso);
  if (category) params.set("category", category);
  return api<CatalogResponse>(`/catalog/search?${params.toString()}`, { signal });
}

export function budgetHintFromSelection(
  talents: TalentItem[],
  venues: VenueItem[],
  draft: EventStudioDraft,
): BudgetHint | null {
  // Catalog starting tariffs are not a duration-, date-, or hall-bound quote.
  // Count every selected ID, even when today's catalog no longer resolves it.
  function uniquePrice(items: (TalentItem | VenueItem)[], id: string): number | null {
    const matches = items.filter(item => item.id === id);
    if (matches.length !== 1) return null;
    const value = matches[0].honorariumFrom;
    return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : null;
  }
  const amounts = [
    ...[...new Set(draft.talentIds)].map(id => uniquePrice(talents, id)),
    ...(draft.venueId ? [uniquePrice(venues, draft.venueId)] : []),
  ];
  if (!amounts.length) return null;
  const priced = amounts.filter((value): value is number => value !== null);
  const knownSubtotalRub = priced.reduce((sum, value) => sum + value, 0);
  // A sum outside the precisely representable integer range cannot be displayed.
  if (!Number.isSafeInteger(knownSubtotalRub)) {
    return { currency: "RUB", knownSubtotalRub: null, pricedCount: 0, unknownCount: amounts.length };
  }
  return {
    currency: "RUB",
    knownSubtotalRub: priced.length ? knownSubtotalRub : null,
    pricedCount: priced.length,
    unknownCount: amounts.length - priced.length,
  };
}

export type StoredDraft = {
  draft: EventStudioDraft;
  savedAt: string;
};

export function loadStoredDraft(): StoredDraft | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = localStorage.getItem(DRAFT_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as StoredDraft;
    if (!parsed.draft) return null;
    return {
      draft: { ...EMPTY_DRAFT, ...parsed.draft },
      savedAt: parsed.savedAt || new Date().toISOString(),
    };
  } catch {
    return null;
  }
}

export function saveStoredDraft(draft: EventStudioDraft): StoredDraft {
  const payload: StoredDraft = { draft, savedAt: new Date().toISOString() };
  localStorage.setItem(DRAFT_KEY, JSON.stringify(payload));
  return payload;
}

export function clearStoredDraft(): void {
  localStorage.removeItem(DRAFT_KEY);
}

export function bumpDraftVersion(draft: EventStudioDraft): EventStudioDraft {
  return { ...draft, version: (draft.version || 1) + 1 };
}

export function isDraftVersionConflict(local: EventStudioDraft, incoming: EventStudioDraft): boolean {
  return Boolean(incoming.version && local.version && incoming.version < local.version);
}

function eventIso(draft: EventStudioDraft): string {
  const base = draft.date || moscowToday();
  const time = draft.startsAt || "12:00";
  return new Date(`${base}T${time}:00+03:00`).toISOString();
}

function talentCategoryCodes(talentIds: string[], talents: TalentItem[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const id of talentIds) {
    const t = talents.find((item) => item.id === id);
    if (!t) continue;
    counts.set(t.categoryCode, (counts.get(t.categoryCode) || 0) + 1);
  }
  return counts;
}

export function newSubmitIdempotencyKey(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) return crypto.randomUUID();
  return `esm-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

/** Stable submit key for this browser tab — survives remount / retry without minting a duplicate event. */
export function getOrCreateSubmitIdempotencyKey(): string {
  if (typeof window === "undefined") return newSubmitIdempotencyKey();
  const existing = sessionStorage.getItem(IDEMPOTENCY_KEY);
  if (existing) return existing;
  const key = readPendingCreate()?.key ?? newSubmitIdempotencyKey();
  sessionStorage.setItem(IDEMPOTENCY_KEY, key);
  return key;
}

export function clearSubmitIdempotency(): void {
  if (typeof window === "undefined") return;
  sessionStorage.removeItem(IDEMPOTENCY_KEY);
  sessionStorage.removeItem(`${IDEMPOTENCY_KEY}:result`);
  sessionStorage.removeItem(`${IDEMPOTENCY_KEY}:complete`);
  sessionStorage.removeItem(`${IDEMPOTENCY_KEY}:pending`);
}

export function peekSubmitIdempotencyResult(idempotencyKey: string): string | null {
  if (typeof window === "undefined") return null;
  const prev = sessionStorage.getItem(IDEMPOTENCY_KEY);
  const prevResult = sessionStorage.getItem(`${IDEMPOTENCY_KEY}:result`);
  if (prev === idempotencyKey && prevResult) return prevResult;
  return null;
}

type SubmitOutcome = { eventId: string; reused: boolean; completion: "complete" | "unconfirmed" };

function completionMarker(key: string, eventId: string): string {
  return JSON.stringify([key, eventId]);
}

export function peekSubmitOutcome(idempotencyKey: string): SubmitOutcome | null {
  const eventId = peekSubmitIdempotencyResult(idempotencyKey);
  if (!eventId) return null;
  const complete = sessionStorage.getItem(`${IDEMPOTENCY_KEY}:complete`) === completionMarker(idempotencyKey, eventId);
  return { eventId, reused: true, completion: complete ? "complete" : "unconfirmed" };
}

type RequestPlan = { resource_type: "artist" | "venue"; resource_id: string; category_code: string };
type PendingCreate = { key: string; actorId: string; orgId: string; workspaceId: string | null; body: string; draft: EventStudioDraft; requests: RequestPlan[] };
const PENDING_CREATE_KEY = `${IDEMPOTENCY_KEY}:pending`;

function stableDraft(draft: EventStudioDraft): string {
  return JSON.stringify(draft, (_key, value) =>
    value && typeof value === "object" && !Array.isArray(value)
      ? Object.fromEntries(Object.keys(value).sort().map((key) => [key, value[key]]))
      : value,
  );
}

export function hasPendingCreate(): boolean {
  return typeof window !== "undefined" && sessionStorage.getItem(PENDING_CREATE_KEY) !== null;
}

function readPendingCreate(): PendingCreate | null {
  const raw = sessionStorage.getItem(PENDING_CREATE_KEY);
  if (raw === null) return null;
  try {
    const value = JSON.parse(raw) as PendingCreate;
    if (typeof value.key !== "string" || !value.key || typeof value.actorId !== "string" || !value.actorId ||
        typeof value.orgId !== "string" || !value.orgId || (value.workspaceId !== null && typeof value.workspaceId !== "string") ||
        typeof value.body !== "string" || !value.draft || typeof value.draft.title !== "string" ||
        !Array.isArray(value.draft.talentIds) || !Array.isArray(value.requests) ||
        JSON.parse(value.body).organization_id !== value.orgId ||
        value.requests.some((item) => !["artist", "venue"].includes(item.resource_type) ||
          typeof item.resource_id !== "string" || typeof item.category_code !== "string")) throw new Error("invalid");
    const expected = [...value.draft.talentIds.map((id) => ["artist", id]),
      ...(value.draft.venueId ? [["venue", value.draft.venueId]] : [])];
    if (JSON.stringify(value.requests.map((item) => [item.resource_type, item.resource_id])) !== JSON.stringify(expected)) throw new Error("invalid");
    return value;
  } catch {
    throw new Error("Не удалось проверить предыдущую попытку создания события. Не отправляйте новую заявку, пока не проверите свои события.");
  }
}

export function pendingCreateDraft(): EventStudioDraft | null {
  try { return readPendingCreate()?.draft ?? null; } catch { return null; }
}

export async function submitEventStudioDraft(
  draft: EventStudioDraft,
  talents: TalentItem[],
  idempotencyKey: string,
): Promise<SubmitOutcome> {
  if (!prepareOrdinaryDraftSession()) throw new Error(LEGACY_SUBMISSION_REVIEW_MESSAGE);
  let pending = readPendingCreate();
  if (pending && (pending.key !== idempotencyKey || stableDraft(pending.draft) !== stableDraft(draft))) {
    throw new Error("Предыдущая попытка создания события ещё не подтверждена. Восстановите исходный черновик или проверьте свои события.");
  }
  const cached = peekSubmitOutcome(idempotencyKey);
  if (cached && !pending) return cached;
  const token = getToken();
  const activeOrg = getActiveOrg();
  const sameContext = () => getToken() === token && getActiveOrg() === activeOrg;

  // Only a matched, migration-ready server advertises this guarantee. Never retry a legacy POST blindly.
  if (!cached) {
    const health = await api<{ event_create_idempotency_v1?: boolean }>("/health", { cache: "no-store" });
    if (health.event_create_idempotency_v1 !== true) {
      throw new Error("Безопасное создание события временно недоступно. Проверьте свои события и попробуйте позже.");
    }
  }
  const me = await api<{ id: string; organizations: { id: string; kind: string }[]; active_organization_id?: string }>("/me");
  if (!sameContext() || typeof me.id !== "string" || !me.id) throw new Error("Не удалось подтвердить текущий аккаунт. Обновите страницу.");
  const org =
    me.organizations.find((o) => o.id === me.active_organization_id && o.kind === "customer") ||
    me.organizations.find((o) => o.kind === "customer") ||
    me.organizations[0];
  if (!org) throw new Error("Сначала войдите как заказчик");
  const workspaceId = me.active_organization_id ?? null;

  // Re-check storage after awaited reads; another submit may have persisted a pending operation.
  if (!prepareOrdinaryDraftSession()) throw new Error(LEGACY_SUBMISSION_REVIEW_MESSAGE);
  pending = readPendingCreate();
  if (pending && (pending.key !== idempotencyKey || pending.actorId !== me.id ||
      pending.orgId !== org.id || pending.workspaceId !== workspaceId ||
      stableDraft(pending.draft) !== stableDraft(draft))) {
    throw new Error("Предыдущая попытка создания события относится к другому аккаунту, пространству или черновику. Проверьте свои события.");
  }
  const raced = peekSubmitOutcome(idempotencyKey);
  if (raced) return raced;

  if (!pending) {
    if (draft.talentIds.some((id) => !talents.some((talent) => talent.id === id))) {
      throw new Error("Не удалось подтвердить выбранных артистов. Обновите каталог и повторите попытку или выберите артистов заново.");
    }
    const roleCounts = talentCategoryCodes(draft.talentIds, talents);
    const requirements = [...roleCounts.entries()].map(([category_code, qty]) => ({ category_code, qty }));
    if (draft.venueId) requirements.push({ category_code: "venue", qty: 1 });
    const requests: RequestPlan[] = draft.talentIds.map((id) => ({
      resource_type: "artist", resource_id: id, category_code: talents.find((talent) => talent.id === id)!.categoryCode,
    }));
    if (draft.venueId) requests.push({ resource_type: "venue", resource_id: draft.venueId, category_code: "venue" });
    const body = JSON.stringify({
      organization_id: org.id,
      title: draft.title.trim() || draft.kind || "Событие",
      city: draft.city || "Москва",
      event_date: eventIso(draft),
      guest_count: draft.guests || 50,
      budget_rub: draft.assemblyV5?.budget ?? null,
      requirements,
      notes: [
        `формат:${draft.kind}`,
        `окончание:${draft.endsAt}`,
        ...(draft.assemblyV5?.rider?.requirements?.length ? [`райдер:${draft.assemblyV5.rider.requirements.join(",")}`] : []),
        ...(draft.assemblyV5?.rider?.notes ? [`пожелания:${draft.assemblyV5.rider.notes}`] : []),
        draft.date ? `дата:${draft.date}` : "дата:позже",
        `состав:${draft.talentIds.length || 0}`,
        draft.venueId ? `площадка:${draft.venueId}` : "площадка:не выбрана",
        ...((draft.assemblyV5 as { hall?: string | null } | undefined)?.hall ? [`зал:${(draft.assemblyV5 as { hall?: string | null }).hall}`] : []),
        `требования:${draft.requirements.join(",")}`,
        `idempotency:${idempotencyKey}`,
      ].join("; "),
    });
    pending = { key: idempotencyKey, actorId: me.id, orgId: org.id, workspaceId, body, draft, requests };
    // A failed write must stop before the network request, so no untrackable create is attempted.
    sessionStorage.setItem(IDEMPOTENCY_KEY, idempotencyKey);
    sessionStorage.setItem(PENDING_CREATE_KEY, JSON.stringify(pending));
  }

  const created = await api<{ id: string; requirements?: { id: string; category_code: string }[]; replayed?: boolean }>("/events", {
    method: "POST",
    headers: { "Idempotency-Key": pending.key },
    body: pending.body,
  }).catch(() => {
    throw new Error("Не удалось подтвердить создание события. Исходный запрос сохранён; повторите попытку с этим же черновиком или проверьте свои события.");
  });
  if (!sameContext() || typeof created.id !== "string" || !created.id) {
    throw new Error("Не удалось подтвердить результат создания события в текущем аккаунте. Проверьте свои события.");
  }

  const unconfirmed: SubmitOutcome = { eventId: created.id, reused: created.replayed === true, completion: "unconfirmed" };
  try {
    sessionStorage.setItem(IDEMPOTENCY_KEY, idempotencyKey);
    sessionStorage.removeItem(`${IDEMPOTENCY_KEY}:complete`);
    sessionStorage.setItem(`${IDEMPOTENCY_KEY}:result`, created.id);
    // A replay may belong to a concurrent first sender; an absent proof is also unsafe.
    if (created.replayed !== false) return unconfirmed;

    const reqByCategory = new Map((created.requirements || []).map((r) => [r.category_code, r.id]));
    for (const item of pending.requests) {
      if (!sameContext()) return unconfirmed;
      await api(`/events/${created.id}/requests`, {
        method: "POST",
        body: JSON.stringify({
          resource_type: item.resource_type,
          resource_id: item.resource_id,
          requirement_id: reqByCategory.get(item.category_code) || undefined,
        }),
      });
    }
    sessionStorage.setItem(`${IDEMPOTENCY_KEY}:complete`, completionMarker(idempotencyKey, created.id));
  } catch {
    return unconfirmed;
  }

  try { clearStoredDraft(); } catch { /* Acknowledged delivery stays complete even if local cleanup failed. */ }
  return { eventId: created.id, reused: false, completion: "complete" };
}
