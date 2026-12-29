"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { useParams } from "next/navigation";
import { api, ApiError, getActiveOrg, getToken } from "@/lib/api";
import { CATEGORY, KIND_LABEL, categoryLabel } from "@/lib/copy";
import { formatWhen, guestsLabel, money, moscowDate } from "@/lib/format";
import { loginHref } from "@/lib/next";
import {
  qtyOf,
  requestsForRole,
  unmatchedRequests,
  dayOpsVisible,
  type DayStatus,
  type EventRequestLite,
  type RequirementLite,
} from "@/lib/eventDayOps";
import { projectEventPreparation, type PreparationStage } from "@/lib/eventPreparation";
import { projectEventEstimate, type EstimateEvidence } from "@/lib/eventEstimate";
import { STATUS_LABEL } from "@/lib/status";
import styles from "./control-room.module.css";
import { isConversationEntityId, requestConversationHref } from "@/lib/requestConversation";

type Requirement = RequirementLite & { notes?: string; required?: boolean };

type DraftItem = {
  id?: string;
  category_code: string;
  qty: number;
  role_label: string;
};

type EventRequest = EventRequestLite & {
  resource_type?: string;
  resource_id?: string;
  resource_name?: string | null;
  booking_status?: string | null;
  offer_total_rub?: number | null;
  estimate?: unknown;
};

type EventDetail = {
  id: string;
  title: string;
  status: string;
  city?: string;
  event_date: string;
  guest_count?: number;
  budget_rub?: number | null; // the customer's limit, not a price
  notes?: string;
  organization_id?: string;
  requirements?: Requirement[];
  requests?: EventRequest[];
  readiness?: unknown;
};

const WRITE_ROLES = new Set(["owner", "admin", "manager"]);
const CATEGORY_CODES = Object.keys(CATEGORY);

function chipCls(status: string): string {
  if (status === "Confirmed" || status === "Completed") return "ok";
  if (status === "Dispute" || status === "Cancelled") return "bad";
  if (status === "DateHeld" || status === "AwaitingPayment") return "wait";
  return "live";
}

function searchHref(
  date: string,
  category: string,
  city?: string,
  eventId?: string,
  requirementId?: string,
  exclude?: string[],
): string {
  const q = new URLSearchParams({ date });
  if (category) q.set("category", category);
  if (category === "venue") q.set("kind", "venue");
  if (city) q.set("city", city);
  if (eventId) q.set("event", eventId);
  if (requirementId) q.set("requirement", requirementId);
  if (exclude?.length) q.set("exclude", exclude.join(","));
  return `/search?${q.toString()}`;
}

type ReplacementPlan = {
  needs_replacement: boolean;
  open_slots: number;
  cancelled_requests: { id: string; resource_name?: string | null; status: string }[];
  exclude_resource_ids: string[];
  search: { date: string; category: string; city: string; exclude?: string };
};

function DayStatusPanel({
  eventId,
  canWrite,
  onUpdated,
}: {
  eventId: string;
  canWrite: boolean;
  onUpdated: () => void;
}) {
  const [day, setDay] = useState<DayStatus | null>(null);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    let cancelled = false;
    api<DayStatus>(`/events/${eventId}/day-status`)
      .then((data) => {
        if (!cancelled) {
          setDay(data);
          setError("");
        }
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(err instanceof Error ? err.message : "Не удалось загрузить статус дня");
      });
    return () => {
      cancelled = true;
    };
  }, [eventId]);

  async function act(path: string) {
    setBusy(path);
    setError("");
    try {
      const res = await api<{ day_status?: DayStatus; event_status?: string }>(path, { method: "POST" });
      if (res.day_status) setDay(res.day_status);
      onUpdated();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Не удалось выполнить действие");
    } finally {
      setBusy("");
    }
  }

  async function actBooking(bookingId: string, action: "check-in" | "check-out") {
    setBusy(`${action}-${bookingId}`);
    setError("");
    try {
      await api(`/bookings/${bookingId}/${action}`, { method: "POST" });
      const fresh = await api<DayStatus>(`/events/${eventId}/day-status`);
      setDay(fresh);
      onUpdated();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Не удалось выполнить действие");
    } finally {
      setBusy("");
    }
  }

  if (error && !day) {
    return (
      <p className="timeline" role="alert">
        {error}
      </p>
    );
  }
  if (!dayOpsVisible(day)) return null;

  const d = day!;
  return (
    <section className="reveal">
      <h2>День события</h2>
      <article className="card tint">
        <p className="timeline">
          Подтверждено: {d.summary.confirmed} · в работе: {d.summary.in_progress} · завершено:{" "}
          {d.summary.completed}
        </p>
        {canWrite ? (
          <p>
            {d.can_event_check_in ? (
              <button
                type="button"
                className="btn"
                disabled={Boolean(busy)}
                onClick={() => void act(`/events/${eventId}/check-in`)}
              >
                {busy === `/events/${eventId}/check-in` ? "Отмечаем…" : "Начать день (check-in)"}
              </button>
            ) : null}{" "}
            {d.can_event_check_out ? (
              <button
                type="button"
                className="secondary"
                disabled={Boolean(busy)}
                onClick={() => void act(`/events/${eventId}/check-out`)}
              >
                {busy === `/events/${eventId}/check-out` ? "Завершаем…" : "Завершить день (check-out)"}
              </button>
            ) : null}
          </p>
        ) : null}
        <ul className="timeline" style={{ listStyle: "none", padding: 0, margin: 0 }}>
          {d.bookings.map((item) => (
            <li key={item.booking_id} style={{ marginBottom: "0.75rem" }}>
              <strong>{item.resource_name || "Исполнитель"}</strong>{" "}
              <span className={`chip ${chipCls(item.booking_status)}`}>
                {STATUS_LABEL[item.booking_status] || item.booking_status}
              </span>
              {canWrite && item.can_check_in ? (
                <>
                  {" "}
                  <button
                    type="button"
                    className="secondary"
                    disabled={Boolean(busy)}
                    onClick={() => void actBooking(item.booking_id, "check-in")}
                  >
                    Check-in
                  </button>
                </>
              ) : null}
              {canWrite && item.can_check_out ? (
                <>
                  {" "}
                  <button
                    type="button"
                    className="secondary"
                    disabled={Boolean(busy)}
                    onClick={() => void actBooking(item.booking_id, "check-out")}
                  >
                    Check-out
                  </button>
                </>
              ) : null}
            </li>
          ))}
        </ul>
        {error ? (
          <p className="timeline" role="alert">
            {error}
          </p>
        ) : null}
      </article>
    </section>
  );
}

function ReplacementPanel({
  eventId,
  requirementId,
  label,
  date,
  city,
  category,
}: {
  eventId: string;
  requirementId: string;
  label: string;
  date: string;
  city?: string;
  category: string;
}) {
  const [plan, setPlan] = useState<ReplacementPlan | null>(null);
  const [loadError, setLoadError] = useState("");

  useEffect(() => {
    let cancelled = false;
    api<ReplacementPlan>(`/events/${eventId}/requirements/${requirementId}/replacement`)
      .then((data) => {
        if (!cancelled) {
          setPlan(data);
          setLoadError("");
        }
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setPlan(null);
          setLoadError(err instanceof Error ? err.message : "Не удалось загрузить план замены");
        }
      });
    return () => {
      cancelled = true;
    };
  }, [eventId, requirementId]);

  if (loadError) {
    return (
      <p className="timeline" role="alert">
        {loadError}
      </p>
    );
  }
  if (!plan?.needs_replacement) return null;

  const exclude = plan.exclude_resource_ids;
  return (
    <article className="card tint" style={{ marginTop: "0.75rem" }}>
      <strong>Замена: {label}</strong>
      <p className="timeline">
        Нужно закрыть {plan.open_slots} {plan.open_slots === 1 ? "позицию" : "позиции"}. Предыдущие исполнители исключены из
        каталога.
      </p>
      <ul className="timeline" style={{ listStyle: "none", padding: 0, margin: 0 }}>
        {plan.cancelled_requests.map((item) => (
          <li key={item.id}>
            {item.resource_name || "Исполнитель"} — {STATUS_LABEL[item.status] || item.status}
          </li>
        ))}
      </ul>
      <p>
        <Link
          className="btn"
          href={searchHref(date, category, city || plan.search.city, eventId, requirementId, exclude)}
        >
          Подобрать замену
        </Link>
      </p>
    </article>
  );
}

const SECURED = new Set(["Confirmed", "InProgress", "Completed"]);
function isSecured(item: EventRequest): boolean {
  return isActiveOfferRequest(item) && isConversationEntityId(item.booking_id) && SECURED.has(item.booking_status || "");
}
const PENDING_STAGES = new Set<PreparationStage>(["request_sent", "offer_received", "negotiation", "date_held", "awaiting_contract", "awaiting_payment", "dispute"]);
const PREPARATION_ACTION_COPY: Partial<Record<PreparationStage, string>> = {
  offer_received: "Предложение получено. Проверьте условия сделки.",
  date_held: "Дата удерживается, но сделка ещё не подтверждена. Проверьте условия.",
  awaiting_contract: "Договор ещё не оформлен. Проверьте условия сделки.",
  awaiting_payment: "Ожидается оплата. Проверьте условия сделки.",
  dispute: "По сделке открыт спор. Проверьте его состояние.",
};
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function optionalText(value: unknown): boolean {
  return value == null || typeof value === "string";
}
function isRequirements(value: unknown): value is Requirement[] {
  return Array.isArray(value) && value.every(item => isRecord(item)
    && isConversationEntityId(item.id) && typeof item.category_code === "string"
    && typeof item.qty === "number" && Number.isSafeInteger(item.qty) && item.qty > 0
    && optionalText(item.role_label) && optionalText(item.notes));
}
function isRequests(value: unknown): value is EventRequest[] {
  return Array.isArray(value) && value.every(item => isRecord(item)
    && isConversationEntityId(item.id) && typeof item.status === "string"
    && ["requirement_id","booking_id","quote_id","booking_status","resource_type","resource_id","resource_name"]
      .every(key => optionalText(item[key])));
}
function teamShape(event: EventDetail): "loaded" | "missing" | "malformed" {
  if ((event.requirements !== undefined && !isRequirements(event.requirements))
    || (event.requests !== undefined && !isRequests(event.requests))) return "malformed";
  return isRequirements(event.requirements) && isRequests(event.requests) ? "loaded" : "missing";
}
function toDraft(items: Requirement[]): DraftItem[] {
  return items.map((item) => ({
    id: item.id,
    category_code: item.category_code,
    qty: qtyOf(item.qty),
    role_label: item.role_label || "",
  }));
}

const INACTIVE_OFFERS = new Set(["Cancelled", "Declined", "Expired"]);
function isActiveOfferRequest(item: EventRequest): boolean {
  return !INACTIVE_OFFERS.has(item.status) && !INACTIVE_OFFERS.has(item.booking_status ?? "");
}
function RequestDeal({ item, allowChat, estimate }: { item: EventRequest; allowChat: boolean; estimate?: EstimateEvidence }) {
  const status = INACTIVE_OFFERS.has(item.status) ? item.status : item.booking_status || item.status;
  return (
    <p className="timeline">
      {item.resource_name ? <strong>{item.resource_name} </strong> : null}
      <span className={`chip ${chipCls(status)} ${status === "DateHeld" ? styles.held : isSecured(item) ? styles.secured : ""}`}>{status === "DateHeld" ? "Дата удерживается — не подтверждено" : STATUS_LABEL[status] || status}</span>
      {isActiveOfferRequest(item) && estimate?.state !== "inactive" ? (
        estimate?.state === "confirmed" && estimate.contracted_rub !== null
          ? <span> · Подтверждённая сумма: {money(estimate.contracted_rub)}{estimate.current_offer_rub !== null && estimate.current_offer_rub !== estimate.contracted_rub ? ` · Текущий оффер (не подтверждён): ${money(estimate.current_offer_rub)}` : ""}</span>
          : estimate?.state === "alternative" && estimate.current_offer_rub !== null
            ? <span> · Предложение: {money(estimate.current_offer_rub)}</span>
            : estimate?.state === "accepted" && estimate.accepted_offer_rub !== null
              ? <span> · Оффер принят: {money(estimate.accepted_offer_rub)} · Сделка не подтверждена</span>
              : <span> · {estimate?.state === "no_offer" ? "Предложения пока нет" : "Сумма не подтверждена"}</span>
      ) : null}
      {isConversationEntityId(item.booking_id) ? (
        <>
          {" "}
          <Link href={`/deals/${item.booking_id}`}>Открыть Deal Room</Link>
        </>
      ) : null}
      {!item.booking_id && item.status !== "Confirmed" ? (
        <span className="timeline"> — сделка ещё не закрыта{allowChat && item.status === "RequestSent" && isConversationEntityId(item.id) ? (
          <> · <Link href={requestConversationHref("customer", item.id)}>Открыть диалог</Link></>
        ) : null}</span>
      ) : null}
    </p>
  );
}

export default function EventPage() {
  const params = useParams<{ id: string }>();
  const [event, setEvent] = useState<EventDetail | null>(null);
  const [error, setError] = useState("");
  const [ready, setReady] = useState(false);
  const [retryable, setRetryable] = useState(false);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [canWrite, setCanWrite] = useState(false);
  const [draft, setDraft] = useState<DraftItem[]>([]);
  const [editError, setEditError] = useState("");
  const [saving, setSaving] = useState(false);
  const [packError, setPackError] = useState("");
  const [editingRoles, setEditingRoles] = useState(false);

  async function loadEvent(id: string, isCurrent = () => true) {
    const [data, me] = await Promise.all([
      api<EventDetail>(`/events/${id}`),
      api<{ organizations?: { id: string; role?: string }[] }>("/me"),
    ]);
    if (!isCurrent()) return;
    setEvent(data);
    setDraft(isRequirements(data.requirements) ? toDraft(data.requirements) : []);
    const org = me.organizations?.find((o) => o.id === data.organization_id);
    setCanWrite(WRITE_ROLES.has(org?.role || ""));
    setError("");
  }

  useEffect(() => {
    const id = params.id;
    if (!id) return;
    let active = true;
    setReady(false);
    setRetryable(false);
    if (!getToken()) {
      setError("Нужен вход");
      setReady(true);
      return;
    }
    loadEvent(id, () => active)
      .catch((err: unknown) => {
        if (!active) return;
        setEvent(null);
        setError(err instanceof Error ? err.message : "Событие недоступно");
        setRetryable(err instanceof ApiError ? err.status >= 500 : err instanceof TypeError);
      })
      .finally(() => { if (active) setReady(true); });
    return () => { active = false; };
  }, [params.id, loadAttempt]);

  useEffect(() => {
    if (event?.title) document.title = `${event.title} · Букер`;
  }, [event?.title]);

  async function saveRequirements() {
    if (!event || !canWrite || teamShape(event) !== "loaded" || projectEventPreparation(event).kind === "unknown") return;
    setSaving(true);
    setEditError("");
    try {
      const items = draft
        .filter((item) => item.category_code)
        .map((item) => ({
          ...(item.id ? { id: item.id } : {}),
          category_code: item.category_code,
          qty: qtyOf(item.qty),
          ...(item.role_label.trim() ? { role_label: item.role_label.trim() } : {}),
        }));
      const res = await api<{ requirements: Requirement[] }>(`/events/${event.id}/requirements`, {
        method: "PUT",
        body: JSON.stringify({ items }),
      });
      setEvent((prev) => (prev ? { ...prev, requirements: res.requirements, readiness: undefined } : prev));
      setLoadAttempt(value => value + 1);
      setDraft(isRequirements(res.requirements) ? toDraft(res.requirements) : []);
    } catch (err) {
      setEditError(err instanceof Error ? err.message : "Не удалось сохранить");
    } finally {
      setSaving(false);
    }
  }

  function addRow() {
    const code = CATEGORY_CODES.find((c) => !draft.some((d) => d.category_code === c)) || CATEGORY_CODES[0];
    setDraft((rows) => [...rows, { category_code: code, qty: 1, role_label: "" }]);
  }

  function updateRow(index: number, patch: Partial<DraftItem>) {
    setDraft((rows) => rows.map((row, i) => (i === index ? { ...row, ...patch } : row)));
  }

  function removeRow(index: number) {
    setDraft((rows) => rows.filter((_, i) => i !== index));
  }

  function openRoleEditor() {
    setEditingRoles(true);
    requestAnimationFrame(() => document.getElementById("event-role-editor")?.scrollIntoView({ block: "center" }));
  }

  if (!ready) {
    return (
      <main className={styles.route}>
        <p className="kicker">Событие</p>
        <h1>Событие</h1>
        <div className="skeleton" style={{ minHeight: 180 }} role="status" aria-label="Загрузка события" />
      </main>
    );
  }

  if (error || !event) {
    return (
      <main className={styles.route}>
        <p className="kicker">Событие</p>
        <h1>Событие</h1>
        <div className={styles.recoveryCard}>
          <p role="alert">
            {error || "Событие недоступно"}
            {error === "Нужен вход" || error === "Нужна авторизация" || error === "Сессия недействительна" ? (
              <>
                . <Link href={loginHref(`/events/${params.id}`)}>Войти</Link>
              </>
            ) : null}
          </p>
          <div className={styles.recoveryActions}>
            {retryable ? (
              <button type="button" className="btn" onClick={() => {
                setReady(false);
                setLoadAttempt(value => value + 1);
              }}>Повторить загрузку события</button>
            ) : null}
            <Link className="btn secondary" href="/cabinet">Вернуться в кабинет</Link>
          </div>
        </div>
      </main>
    );
  }

  const shape = teamShape(event);
  const hasTeamData = shape === "loaded";
  const teamUnavailable = shape === "malformed" ? "Данные состава повреждены" : "Данные состава не загружены";
  const requirements = hasTeamData && isRequirements(event.requirements) ? event.requirements : [];
  const requests = hasTeamData && isRequests(event.requests) ? event.requests : [];
  const allowRequestChat = Boolean(event.organization_id && event.organization_id === getActiveOrg());
  const looseRequests = unmatchedRequests(requests, requirements);
  const preparation = projectEventPreparation(event);
  const known = preparation.kind === "empty" || preparation.kind === "incomplete" || preparation.kind === "ready" ? preparation : null;
  const nextSteps = known?.roles.filter(role => role.confirmed < role.needed) ?? [];
  const looseOpen = looseRequests.filter(item => isActiveOfferRequest(item));
  const estimate = projectEventEstimate(event);
  const estimateFor = (id: string) => estimate.kind === "known" ? estimate.rows.get(id) : undefined;
  const budget = event.budget_rub;
  const budgetKnown = typeof budget === "number" && Number.isFinite(budget) && budget >= 0;
  // The Studio appends a machine-generated submit key; leave all human notes intact.
  const notes = event.notes?.replace(/; idempotency:(?:[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}|esm-\d+-[a-z0-9]*)$/i, "");
  const date = moscowDate(event.event_date);
  const canEditTeam = canWrite && hasTeamData && known !== null;
  let actionText = "Состав пока не указан.";
  let actionControl = null;
  const next = preparation.nextAction;
  if (preparation.kind === "terminal") {
    actionText = preparation.status === "Cancelled" ? "Событие отменено." : "Событие завершено.";
  } else if (preparation.kind === "unknown") {
    actionText = hasTeamData ? "Данные готовности не подтверждены — обновите событие." : `${teamUnavailable} — обновите событие.`;
    actionControl = <button type="button" className="btn" onClick={() => {
      setReady(false);
      setLoadAttempt(value => value + 1);
    }}>Повторить загрузку события</button>;
  } else if (next.kind === "review_deal" || next.kind === "review_check_in_blocker") {
    actionText = next.kind === "review_check_in_blocker"
      ? "Проверить условия допуска к событию: есть незакрытые условия сделки."
      : PREPARATION_ACTION_COPY[next.stage] || "Проверьте условия и текущий этап сделки.";
    actionControl = <Link className="btn" href={`/deals/${next.bookingId}`}>Открыть Deal Room</Link>;
  } else if (next.kind === "find_supplier") {
    const role = known?.roles.find(item => item.requirementId === next.requirementId);
    if (role) {
      const venue = role.categoryCode === "venue";
      actionText = venue ? "Подберите площадку." : `Подберите исполнителя: ${categoryLabel(role.categoryCode) || role.label}.`;
      if (canEditTeam && allowRequestChat) actionControl = <Link className="btn" href={searchHref(date, role.categoryCode, event.city, event.id, role.requirementId)}>{venue ? "Подобрать площадку" : "Найти исполнителя"}</Link>;
    }
  } else if (next.kind === "wait_for_offer") {
    actionText = "Заявка отправлена. Дождитесь предложения.";
    if (allowRequestChat) actionControl = <Link className="btn" href={requestConversationHref("customer", next.requestId)}>Открыть диалог</Link>;
  } else if (next.kind === "review_requests") {
    actionText = "Проверьте открытые заявки и следующие шаги.";
    actionControl = <Link className="btn" href="#event-next-steps">Проверить заявки</Link>;
  } else if (next.kind === "add_roles") {
    actionText = "Добавьте роли, чтобы начать собирать команду.";
    if (canEditTeam) actionControl = <button type="button" className="btn" onClick={openRoleEditor}>Добавить роли</button>;
  } else if (next.kind === "prepare_event_day") {
    actionText = "Все позиции подтверждены. Проверьте остальные условия мероприятия перед его началом.";
  }

  return (
    <main className={`event-reference-page ${styles.route}`}>
      <header className="event-control-hero">
        <div><Link className="deal-back" href="/cabinet">← Мои события</Link><p className="studio-eyebrow">Событие / {event.id.slice(0, 8)}</p><h1>{event.title}</h1><p className="event-control-meta"><span>{formatWhen(event.event_date)}</span>{event.city ? <span>{event.city}</span> : null}{event.guest_count ? <span>{guestsLabel(event.guest_count)}</span> : null}</p><span className={`chip ${chipCls(event.status)}`}>{STATUS_LABEL[event.status] || event.status}</span></div>
        <aside className={`event-readiness ${!known || known.requiredTotal === 0 ? styles.readinessNotice : ""}`}>
          <span className="kicker">Команда события</span>
          {known ? <>
            <strong>{known.confirmedTotal}<span> / {known.requiredTotal}</span></strong>
            <p>{known.requiredTotal === 0 ? "Добавьте роли для вашего события" : "Подтверждённые обязательные позиции"}</p>
            {known.requiredTotal > 0 ? <progress max={known.requiredTotal} value={known.confirmedTotal} aria-label="Закрытие состава" /> : null}
            {known.requiredTotal > known.confirmedTotal ? <p>Осталось подтвердить: {known.requiredTotal - known.confirmedTotal}</p> : null}
            {known.unassignedCount > 0 ? <p>Без роли: {known.unassignedCount}</p> : null}
            {known.checkInBlocked ? <p>Есть незакрытые условия допуска к событию.</p> : null}
          </> : <p>{preparation.kind === "terminal" ? (preparation.status === "Cancelled" ? "Событие отменено." : "Событие завершено.") : hasTeamData ? "Данные готовности не подтверждены" : teamUnavailable}</p>}
        </aside>
      </header>
      <section className={`event-brief card tint ${styles.brief}`} aria-label="Параметры события">
        <dl className="request-detail-facts">
          <div className={styles.budget}><dt>Бюджет (лимит)</dt><dd>{budgetKnown ? `до ${money(budget)}` : budget === null ? "не указан" : "не загружен"}</dd></div>
          <div><dt>Подтверждённые суммы сделок</dt><dd>{estimate.kind === "inactive" ? "Событие отменено" : estimate.kind !== "known" ? "не загружены" : estimate.contractedSubtotalRub !== null ? money(estimate.contractedSubtotalRub) : "пока нет"}</dd>
            {estimate.kind === "known" ? <ul className={styles.estimateMeta} aria-label="Что ещё уточняется">
              <li className={styles.estimateCounts}><span>Предложения: {estimate.alternativeCount}</span><span className={styles.estimateSeparator}>{" · "}</span><span>Принятые офферы: {estimate.acceptedCount}</span></li>
              <li>Обязательных позиций без подтверждённой суммы: {estimate.unfilledPositions}</li>
              {estimate.unknownCount > 0 ? <li>Суммы для уточнения: {estimate.unknownCount}</li> : null}
              <li>Доплаты и остальные расходы уточняются.</li>
            </ul> : null}</div>
          <div><dt>Заметки к событию</dt><dd style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{notes === undefined ? "не загружены" : notes.trim() ? notes : "не указаны"}</dd></div>
        </dl>
        {budgetKnown && estimate.kind === "known" && estimate.contractedSubtotalRub !== null && estimate.contractedSubtotalRub > budget ? <p className="timeline" role="status">Подтверждённые суммы сделок больше вашего лимита на {money(estimate.contractedSubtotalRub - budget)}. Остальные расходы не включены.</p> : null}
      </section>
      <section className={`card ${styles.action}`} aria-label="Ближайшее действие">
        <div><h2>Ближайшее действие</h2><p>{actionText}</p></div>
        {actionControl}
      </section>
      <div className="event-control-actions">
        {canEditTeam ? <button type="button" className="secondary" onClick={openRoleEditor}>Редактировать состав</button> : null}
        <button
          type="button"
          className="secondary"
          onClick={() => {
            setPackError("");
            void api<Record<string, unknown>>(`/events/${event.id}/offline-pack`)
              .then((pack) => {
                const blob = new Blob([JSON.stringify(pack, null, 2)], { type: "application/json" });
                const url = URL.createObjectURL(blob);
                const a = document.createElement("a");
                a.href = url;
                a.download = `event-${event.id.slice(0, 8)}-offline-pack.json`;
                a.click();
                URL.revokeObjectURL(url);
              })
              .catch((err: unknown) => {
                setPackError(err instanceof Error ? err.message : "Не удалось скачать offline-pack");
              });
          }}
        >
          Скачать план события
        </button>
      </div>
      {packError ? (
        <p className="timeline" role="alert">
          {packError}
        </p>
      ) : null}
      <DayStatusPanel eventId={event.id} canWrite={canEditTeam} onUpdated={() => void loadEvent(event.id)} />
      <div className="event-control-body">
      <section className="event-team-section" id="event-team"><div className="event-section-title"><h2>Команда события</h2><span>{hasTeamData ? `${requirements.length} ролей` : "Не загружено"}</span></div>
      {canEditTeam ? (
        <details id="event-role-editor" className="card event-role-editor" open={editingRoles} onToggle={(e) => setEditingRoles(e.currentTarget.open)}>
          <summary>Состав и роли <span aria-hidden="true">+</span></summary>
          <p className="timeline">Добавьте роли и укажите, сколько участников нужно.</p>
          {draft.length === 0 ? <p className="timeline">Пока нет позиций — добавьте роль.</p> : null}
          {draft.map((row, index) => (
            <div className="event-role-edit-row" key={row.id || `draft-${index}`}>
              <label>
                Категория{" "}
                <select
                  value={row.category_code}
                  onChange={(e) => updateRow(index, { category_code: e.target.value })}
                >
                  {CATEGORY_CODES.map((code) => (
                    <option key={code} value={code}>
                      {categoryLabel(code)}
                    </option>
                  ))}
                </select>
              </label>{" "}
              <label>
                Кол-во{" "}
                <input
                  type="number"
                  min={1}
                  max={20}
                  value={row.qty}
                  onChange={(e) => updateRow(index, { qty: qtyOf(Number(e.target.value)) })}
                />
              </label>{" "}
              <label>
                Подпись{" "}
                <input
                  type="text"
                  placeholder="необязательно"
                  value={row.role_label}
                  onChange={(e) => updateRow(index, { role_label: e.target.value })}
                />
              </label>{" "}
              <button type="button" className="secondary" onClick={() => removeRow(index)}>
                Убрать
              </button>
            </div>
          ))}
          <p>
            <button type="button" className="secondary" onClick={addRow}>
              Добавить роль
            </button>{" "}
            <button type="button" disabled={saving} onClick={() => void saveRequirements()}>
              {saving ? "Сохраняем…" : "Сохранить состав"}
            </button>
          </p>
          {editError ? (
            <p className="timeline" role="alert">
              {editError}
            </p>
          ) : null}
        </details>
      ) : null}
      {!hasTeamData ? (
        <p className={styles.stateNotice}>{teamUnavailable}.</p>
      ) : requirements.length === 0 ? (
        <p className={styles.stateNotice}>Состав пока не указан. Добавьте роли в заявке — цена на этом экране не считается.</p>
      ) : (
        <div className="event-team-list">
          {requirements.map((req, i) => {
            const code = req.category_code;
            const label = categoryLabel(code) || req.role_label || code;
            const roleRequests = requestsForRole(requests, req.id);
            const role = known?.roles.find(item => item.requirementId === req.id);
            const pending = role?.requests.filter(item => PENDING_STAGES.has(item.stage)).length ?? 0;
            return (
              <article className="card event-role-card" key={req.id || `${code}-${i}`}>
                <div className="event-role-name"><span className="event-role-symbol" aria-hidden="true">{code === "dj" ? "♫" : code === "photo" ? "◎" : code === "host" ? "♧" : "✧"}</span><strong>{label}</strong><span className="event-role-quantity">{role ? `${role.confirmed} / ${role.needed}${pending > 0 ? ` · в работе: ${pending}` : ""}` : req.required === false ? "Необязательная позиция" : "Статус не подтверждён"}</span></div>

                {req.notes && roleRequests.length === 0 ? <p className="timeline">{req.notes}</p> : null}
                {roleRequests.map((item) => (
                  <RequestDeal key={item.id} item={item} allowChat={allowRequestChat} estimate={estimateFor(item.id)} />
                ))}
                {canEditTeam && allowRequestChat ? <p>
                  <Link className="event-role-search" href={searchHref(date, code, event.city, event.id, req.id)}>{code === "venue" ? "Подобрать площадку на эту дату" : "Найти на эту дату"} <span aria-hidden="true">→</span></Link>
                </p> : null}
              </article>
            );
          })}
        </div>
      )}
      </section>
      {known && (requirements.length > 0 || looseOpen.length > 0) ? (
        <section className="event-next-steps" id="event-next-steps">
          <div className="event-section-title"><h2>Следующие шаги</h2><span>К событию</span></div>
          <article className="card tint">
            {nextSteps.length === 0 && looseOpen.length === 0 ? (
              <p className="timeline">{known.checkInBlocked ? "Проверьте незакрытые условия допуска к событию." : known.crewReady ? "Обязательные позиции подтверждены. Проверьте остальные условия мероприятия." : "Обязательные позиции не указаны."}</p>
            ) : <>
              {nextSteps.length > 0 ? <ul className="timeline" style={{ listStyle: "none", padding: 0, margin: 0 }}>
                {nextSteps.map(role => {
                  const active = role.requests.filter(item => item.stage !== "inactive" && item.stage !== "resolved");
                  const missing = active.length < role.needed;
                  const waiting = active.some(item => item.stage === "request_sent");
                  const venue = role.categoryCode === "venue";
                  const label = categoryLabel(role.categoryCode) || role.label;
                  const roleRequests = requestsForRole(requests, role.requirementId);
                  const inactive = role.requests.some(item => item.stage === "inactive");
                  return <li key={role.requirementId} style={{ marginBottom: "1rem" }}>
                    <strong>{label}</strong>
                    {role.needed - role.confirmed > 1 ? <span className="timeline"> — нужно ещё {role.needed - role.confirmed}</span> : null}
                    <p className="timeline">Следующий шаг: {missing ? venue ? "Подберите площадку" : "подберите артиста" : waiting ? venue ? "дождитесь предложения площадки" : "дождитесь предложения артиста" : "согласуйте условия"}
                      {role.confirmed > 0 ? ` (${role.confirmed} из ${role.needed} подтверждено)` : null}
                    </p>
                    {roleRequests.filter(item => !isSecured(item)).map(item => <RequestDeal key={item.id} item={item} allowChat={allowRequestChat} estimate={estimateFor(item.id)} />)}
                    {canEditTeam && allowRequestChat ? missing && inactive ? <ReplacementPanel eventId={event.id} requirementId={role.requirementId} label={label} date={date} city={event.city} category={role.categoryCode} /> : <p><Link className="btn" href={searchHref(date, role.categoryCode, event.city, event.id, role.requirementId)}>{venue ? "Подобрать площадку" : "Найти"}</Link></p> : null}
                  </li>;
                })}
              </ul> : null}
              {looseOpen.length > 0 ? <div>
                <strong>Заявки без роли</strong>
                <p className="timeline">Эти заявки не учитываются в подтверждённом составе.</p>
                {looseOpen.map(item => <RequestDeal key={item.id} item={item} allowChat={allowRequestChat} estimate={estimateFor(item.id)} />)}
              </div> : null}
            </>}
          </article>
        </section>
      ) : null}
      </div>
      {hasTeamData && looseRequests.length > 0 ? (
        <>
          <h2>Приглашённые отдельно</h2>
          <article className="card tint">
            <p className="timeline">
              Здесь ваши прямые приглашения из профилей. Ответы и договорённости сохраняются в каждой заявке.
            </p>
            <div className="grid">
              {looseRequests.map((item) => (
                <article className="card" key={item.id}>
                  <strong>{item.resource_name || KIND_LABEL[item.resource_type || ""] || "Заявка"}</strong>
                  <RequestDeal item={item} allowChat={allowRequestChat} estimate={estimateFor(item.id)} />
                </article>
              ))}
            </div>
          </article>
        </>
      ) : null}
      <p>
        <Link href="/cabinet">Кабинет</Link>
      </p>
    </main>
  );
}
