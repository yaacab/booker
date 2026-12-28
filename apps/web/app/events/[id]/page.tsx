"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { useParams } from "next/navigation";
import { api, ApiError, getActiveOrg, getToken } from "@/lib/api";
import { CATEGORY, KIND_LABEL, categoryLabel } from "@/lib/copy";
import { formatWhen, guestsLabel, money, moscowDate } from "@/lib/format";
import { loginHref } from "@/lib/next";
import {
  BLOCKER_LABEL,
  buildNextSteps,
  isClosedRequest,
  openLooseRequests,
  needsReplacement,
  qtyOf,
  requestsForRole,
  unmatchedRequests,
  dayOpsVisible,
  type DayStatus,
  type EventRequestLite,
  type RequirementLite,
} from "@/lib/eventDayOps";
import { STATUS_LABEL } from "@/lib/status";
import styles from "./control-room.module.css";
import { isConversationEntityId, requestConversationHref } from "@/lib/requestConversation";

type Requirement = RequirementLite & { notes?: string };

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

// a role is secured only by a confirmed deal; a held date or an accepted offer is still "in progress"
const SECURED = new Set(["Confirmed", "Completed"]);
function isSecured(item: EventRequest): boolean {
  return SECURED.has(item.booking_status || "") || SECURED.has(item.status);
}

// requests sent from a profile carry no role: attach them to the matching role so the team view is not "empty"
function attachLoose(requests: EventRequest[], requirements: Requirement[]): EventRequest[] {
  const ids = new Set(requirements.map((r) => r.id).filter(Boolean));
  const venueRoles = requirements.filter((r) => r.category_code === "venue" && r.id);
  const artistRoles = requirements.filter((r) => r.category_code !== "venue" && r.id);
  return requests.map((item) => {
    if (item.requirement_id && ids.has(item.requirement_id)) return item;
    const pool = item.resource_type === "venue" || item.resource_type === "hall" ? venueRoles : item.resource_type === "artist" ? artistRoles : [];
    return pool.length === 1 ? { ...item, requirement_id: pool[0].id } : item;
  });
}

function securedRate(requirements: Requirement[], requests: EventRequest[]): { closed: number; total: number } {
  let total = 0;
  let closed = 0;
  for (const req of requirements) {
    const need = qtyOf(req.qty);
    total += need;
    closed += Math.min(need, requestsForRole(requests, req.id).filter((r) => isSecured(r as EventRequest)).length);
  }
  return { closed, total };
}

function fillRate(requirements: Requirement[], requests: EventRequest[]): { closed: number; total: number } {
  let total = 0;
  let closed = 0;
  for (const req of requirements) {
    const need = qtyOf(req.qty);
    total += need;
    const filled = requestsForRole(requests, req.id).filter(isClosedRequest).length;
    closed += Math.min(need, filled);
  }
  return { closed, total };
}

function roleLabel(req: Requirement): string {
  return categoryLabel(req.category_code) || req.role_label || req.category_code;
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
function isOfferAmount(amount: unknown): amount is number {
  return typeof amount === "number" && Number.isFinite(amount) && amount > 0;
}
function RequestDeal({ item, allowChat }: { item: EventRequest; allowChat: boolean }) {
  const status = item.booking_status || item.status;
  return (
    <p className="timeline">
      {item.resource_name ? <strong>{item.resource_name} </strong> : null}
      <span className={`chip ${chipCls(status)} ${status === "DateHeld" ? styles.held : isSecured(item) ? styles.secured : ""}`}>{status === "DateHeld" ? "Дата удерживается — не подтверждено" : STATUS_LABEL[status] || status}</span>
      {isActiveOfferRequest(item) && isOfferAmount(item.offer_total_rub) ? <span> · предложение {money(item.offer_total_rub)}</span> : null}
      {item.booking_id ? (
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
    setDraft(toDraft(data.requirements ?? []));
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
    if (!event || !canWrite || !Array.isArray(event.requirements) || !Array.isArray(event.requests)) return;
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
      setEvent((prev) => (prev ? { ...prev, requirements: res.requirements } : prev));
      setDraft(toDraft(res.requirements));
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

  const requirements = event.requirements ?? [];
  const requests = attachLoose(event.requests ?? [], requirements);
  const allowRequestChat = Boolean(event.organization_id && event.organization_id === getActiveOrg());
  const looseRequests = unmatchedRequests(requests, requirements);
  const looseOpen = openLooseRequests(requests, requirements);
  const nextSteps = buildNextSteps(requirements, requests, roleLabel);
  const { closed: inWorkPositions } = fillRate(requirements, requests);
  const { closed: filledPositions, total: totalPositions } = securedRate(requirements, requests);
  const activeRequests = requests.filter(isActiveOfferRequest);
  const offersKnown = Array.isArray(event.requests) && activeRequests.every(r => r.offer_total_rub === null || isOfferAmount(r.offer_total_rub));
  const offersTotal = activeRequests.reduce((sum, r) => sum + (isOfferAmount(r.offer_total_rub) ? r.offer_total_rub : 0), 0);
  const budget = event.budget_rub;
  const budgetKnown = typeof budget === "number" && Number.isFinite(budget) && budget >= 0;
  // The Studio appends a machine-generated submit key; leave all human notes intact.
  const notes = event.notes?.replace(/; idempotency:(?:[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}|esm-\d+-[a-z0-9]*)$/i, "");
  const date = moscowDate(event.event_date);
  const hasTeamData = Array.isArray(event.requirements) && Array.isArray(event.requests);
  const canEditTeam = canWrite && hasTeamData;
  const activeDeal = activeRequests.find(item => item.booking_id && ["Negotiation", "DateHeld", "AwaitingContract", "AwaitingPayment", "Dispute"].includes(item.booking_status || item.status));
  const missingRole = nextSteps.find(step => step.blocker === "no_request" && !needsReplacement(step));
  const terminal = event.status === "Cancelled" || event.status === "Completed";
  let actionText = "Состав пока не указан.";
  let actionControl = null;
  if (terminal) {
    actionText = event.status === "Cancelled" ? "Событие отменено." : "Событие завершено.";
  } else if (!hasTeamData) {
    actionText = "Данные состава не загружены — проверьте событие позже.";
  } else if (activeDeal) {
    actionText = activeDeal.booking_status === "DateHeld"
      ? "Дата удерживается, но сделка ещё не подтверждена. Проверьте условия."
      : "Проверьте условия и текущий этап сделки.";
    actionControl = <Link className="btn" href={`/deals/${activeDeal.booking_id}`}>Открыть Deal Room</Link>;
  } else if (missingRole) {
    const venue = missingRole.requirement.category_code === "venue";
    actionText = venue ? "Подберите площадку." : `Подберите исполнителя: ${missingRole.label}.`;
    actionControl = <Link className="btn" href={searchHref(date, missingRole.requirement.category_code, event.city, event.id, missingRole.requirement.id)}>{venue ? "Подобрать площадку" : "Найти исполнителя"}</Link>;
  } else if (nextSteps.length || looseOpen.length) {
    actionText = "Проверьте открытые заявки и следующие шаги.";
    actionControl = <Link className="btn" href="#event-next-steps">Проверить заявки</Link>;
  } else if (!totalPositions && canWrite) {
    actionText = "Добавьте роли, чтобы начать собирать команду.";
    actionControl = <button type="button" className="btn" onClick={openRoleEditor}>Добавить роли</button>;
  } else if (totalPositions && filledPositions === totalPositions) {
    actionText = "Все позиции подтверждены. Можно сосредоточиться на дне события.";
  } else if (totalPositions) {
    actionText = "Проверьте состояние сделок в составе.";
    actionControl = <Link className="btn" href="#event-team">Проверить состав</Link>;
  }

  if (!hasTeamData) {
    actionControl = <button type="button" className="btn" onClick={() => {
      setReady(false);
      setLoadAttempt(value => value + 1);
    }}>Повторить загрузку события</button>;
  }

  return (
    <main className={`event-reference-page ${styles.route}`}>
      <header className="event-control-hero">
        <div><Link className="deal-back" href="/cabinet">← Мои события</Link><p className="studio-eyebrow">Событие / {event.id.slice(0, 8)}</p><h1>{event.title}</h1><p className="event-control-meta"><span>{formatWhen(event.event_date)}</span>{event.city ? <span>{event.city}</span> : null}{event.guest_count ? <span>{guestsLabel(event.guest_count)}</span> : null}</p><span className={`chip ${chipCls(event.status)}`}>{STATUS_LABEL[event.status] || event.status}</span></div>
        <aside className={`event-readiness ${!hasTeamData || totalPositions === 0 ? styles.readinessNotice : ""}`}><span className="kicker">Команда события</span>{hasTeamData ? <><strong>{filledPositions}<span> / {totalPositions}</span></strong><p>{totalPositions === 0 ? "Добавьте роли для вашего события" : filledPositions === totalPositions ? "Все позиции подтверждены договором" : inWorkPositions > filledPositions ? `подтверждено договором · ещё ${inWorkPositions - filledPositions} в работе` : "подтверждено договором"}</p>{totalPositions > 0 ? <progress max={totalPositions} value={filledPositions} aria-label="Закрытие состава" /> : null}</> : <p>Данные состава не загружены</p>}</aside>
      </header>
      <section className={`event-brief card tint ${styles.brief}`} aria-label="Параметры события">
        <dl className="request-detail-facts">
          <div className={styles.budget}><dt>Бюджет (лимит)</dt><dd>{budgetKnown ? `до ${money(budget)}` : budget === null ? "не указан" : "не загружен"}</dd></div>
          <div><dt>Предложения исполнителей</dt><dd>{offersKnown ? (offersTotal ? money(offersTotal) : "пока нет") : offersTotal ? `${money(offersTotal)} · не все загружены` : "не загружены"}</dd></div>
          <div><dt>Заметки к событию</dt><dd style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{notes === undefined ? "не загружены" : notes.trim() ? notes : "не указаны"}</dd></div>
        </dl>
        {budgetKnown && offersKnown && offersTotal > budget ? <p className="timeline" role="status">Сумма предложений больше вашего лимита на {money(offersTotal - budget)} — обсудите условия в сделках или измените лимит.</p> : null}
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
        <p className={styles.stateNotice}>Данные состава не загружены.</p>
      ) : requirements.length === 0 ? (
        <p className={styles.stateNotice}>Состав пока не указан. Добавьте роли в заявке — цена на этом экране не считается.</p>
      ) : (
        <div className="event-team-list">
          {requirements.map((req, i) => {
            const code = req.category_code;
            const label = categoryLabel(code) || req.role_label || code;
            const roleRequests = requestsForRole(requests, req.id);
            return (
              <article className="card event-role-card" key={req.id || `${code}-${i}`}>
                <div className="event-role-name"><span className="event-role-symbol" aria-hidden="true">{code === "dj" ? "♫" : code === "photo" ? "◎" : code === "host" ? "♧" : "✧"}</span><strong>{label}</strong><span className="event-role-quantity">{roleRequests.filter(isSecured).length} / {qtyOf(req.qty)}{roleRequests.some((r) => isClosedRequest(r) && !isSecured(r)) ? " · в работе" : ""}</span></div>

                {req.notes && roleRequests.length === 0 ? <p className="timeline">{req.notes}</p> : null}
                {roleRequests.map((item) => (
                  <RequestDeal key={item.id} item={item} allowChat={allowRequestChat} />
                ))}
                <p>
                  <Link className="event-role-search" href={searchHref(date, code, event.city, event.id, req.id)}>{code === "venue" ? "Подобрать площадку на эту дату" : "Найти на эту дату"} <span aria-hidden="true">→</span></Link>
                </p>
              </article>
            );
          })}
        </div>
      )}
      </section>
      {hasTeamData && (requirements.length > 0 || looseOpen.length > 0) ? (
        <section className="event-next-steps" id="event-next-steps">
          <div className="event-section-title"><h2>Следующие шаги</h2><span>К событию</span></div>
          <article className="card tint">
            {nextSteps.length === 0 && looseOpen.length === 0 ? (
              <p className="timeline">{filledPositions === totalPositions ? "Все роли подтверждены договором — можно сосредоточиться на дне события." : "Исполнители по всем ролям найдены. Осталось завершить сделки: подписать договор и оплатить — в комнате каждой сделки."}</p>
            ) : (
              <>
                {nextSteps.length > 0 ? (
                  <ul className="timeline" style={{ listStyle: "none", padding: 0, margin: 0 }}>
                    {nextSteps.map((step) => (
                      <li key={step.requirement.id || step.label} style={{ marginBottom: "1rem" }}>
                        <strong>{step.label}</strong>
                        {step.openSlots > 1 ? (
                          <span className="timeline"> — нужно ещё {step.openSlots}</span>
                        ) : null}
                        <p className="timeline">
                          Следующий шаг: {step.requirement.category_code === "venue" && step.blocker !== "no_booking" ? step.blocker === "no_request" ? "Подберите площадку" : "дождитесь предложения площадки" : BLOCKER_LABEL[step.blocker]}
                          {step.filled > 0 ? ` (${step.filled} из ${step.need} закрыто)` : null}
                        </p>
                        {step.openRequests.map((item) => (
                          <RequestDeal key={item.id} item={item} allowChat={allowRequestChat} />
                        ))}
                        {needsReplacement(step) ? (
                          <ReplacementPanel
                            eventId={event.id}
                            requirementId={step.requirement.id || ""}
                            label={step.label}
                            date={date}
                            city={event.city}
                            category={step.requirement.category_code}
                          />
                        ) : (
                          <p>
                            <Link
                              className="btn"
                              href={searchHref(
                                date,
                                step.requirement.category_code,
                                event.city,
                                event.id,
                                step.requirement.id,
                              )}
                            >
                              {step.requirement.category_code === "venue" ? "Подобрать площадку" : "Найти"}
                            </Link>
                          </p>
                        )}
                      </li>
                    ))}
                  </ul>
                ) : null}
                {looseOpen.length > 0 ? (
                  <div>
                    <strong>Заявки без роли</strong>
                    <p className="timeline">Привяжите к позиции состава или закройте в Deal Room.</p>
                    {looseOpen.map((item) => (
                      <RequestDeal key={item.id} item={item} allowChat={allowRequestChat} />
                    ))}
                  </div>
                ) : null}
              </>
            )}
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
                  <RequestDeal item={item} allowChat={allowRequestChat} />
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
