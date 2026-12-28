"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { api, ApiError, getActiveOrg, getToken, isWriteRole } from "@/lib/api";
import { formatWhen } from "@/lib/format";
import { loginHref } from "@/lib/next";
import { isConversationEntityId, requestConversationHref, type ConversationRole } from "@/lib/requestConversation";
import styles from "./RequestConversationPanel.module.css";

type Scope = { token: string; orgId: string };
type InboxThread = {
  conversation_id: string; request_id: string; request_status: string;
  viewer_org_id: string; viewer_side: string; can_write: boolean;
  booking_id: string | null; deal_path: string | null;
  event_title: string; customer_org: string; supplier_org: string;
};
type Message = {
  id: string; body: string; kind: string; created_at: string;
  author_org_id?: string | null; author_name?: string | null;
  attribution_status?: string;
};
type Conversation = {
  conversation_id: string; request_id: string; request_status: string; booking_id: string | null;
  customer_org_id: string; supplier_org_id: string; viewer_org_id: string; viewer_side: string;
  can_write: boolean; messages: Message[];
};
type Approved = {
  scope: Scope; conversationId: string; eventTitle: string; customerName: string; supplierName: string;
  preOffer: boolean; canWrite: boolean; bookingId: string | null; dealPath: string | null; messages: Message[];
};
type View =
  | { kind: "loading" | "guest" | "changed" | "unavailable" }
  | { kind: "error"; message: string }
  | { kind: "ready"; data: Approved };
type Attempt = { scope: Scope; conversationId: string; requestId: string; body: string; key: string };

class ScopeChanged extends Error {}
class Unavailable extends Error {}
const sameScope = (a: Scope, b: Scope) => a.token === b.token && a.orgId === b.orgId;
const currentScope = (s: Scope) => getToken() === s.token && getActiveOrg() === s.orgId;
function assertScope(scope: Scope, signal?: AbortSignal) {
  if (signal?.aborted || !currentScope(scope)) throw new ScopeChanged();
}
function denied(error: unknown) {
  return error instanceof Unavailable || (error instanceof ApiError && [401, 403, 404, 409].includes(error.status));
}
function readError(error: unknown) {
  return error instanceof ApiError ? error.message : "Не удалось загрузить диалог. Повторите попытку.";
}

// The scoped inbox is an allowlist, not a suggestion. Explicit active membership
// and role must match before even asking for private request-conversation data.
async function loadApproved(scope: Scope, role: ConversationRole, id: string, signal: AbortSignal): Promise<Approved> {
  if (!isConversationEntityId(id)) throw new Unavailable();
  assertScope(scope, signal);
  const opts = { signal, cache: "no-store" as const };
  const me = await api<{ organizations: { id: string; kind: string; role: string }[]; active_organization_id: string }>("/me", opts);
  assertScope(scope, signal);
  const member = me.organizations?.find(org => org.id === scope.orgId);
  const expectedKind = role === "performer" ? "artist" : role;
  const side = role === "customer" ? "customer" : "supplier";
  if (!member || member.kind !== expectedKind || me.active_organization_id !== scope.orgId) throw new Unavailable();

  const inbox = await api<{ items: InboxThread[] }>(`/messages/inbox?request_id=${encodeURIComponent(id)}`, opts);
  assertScope(scope, signal);
  const matches = Array.isArray(inbox.items) ? inbox.items.filter(item => item.request_id === id &&
    item.viewer_org_id === scope.orgId && item.viewer_side === side) : [];
  if (matches.length !== 1 || !isConversationEntityId(matches[0].conversation_id)) throw new Unavailable();
  const row = matches[0];

  const thread = await api<Conversation>(`/requests/${encodeURIComponent(id)}/conversation`, opts);
  assertScope(scope, signal);
  if (thread.request_id !== id || thread.conversation_id !== row.conversation_id ||
      thread.viewer_org_id !== scope.orgId || thread.viewer_side !== side ||
      (side === "customer" ? thread.customer_org_id : thread.supplier_org_id) !== scope.orgId ||
      (row.booking_id && row.booking_id !== thread.booking_id) ||
      (thread.booking_id !== null && !isConversationEntityId(thread.booking_id)) ||
      !Array.isArray(thread.messages) || !thread.messages.every(message =>
        isConversationEntityId(message.id) && typeof message.body === "string" && typeof message.kind === "string")) {
    throw new Unavailable();
  }
  // An offer may attach between inbox/detail reads. Only advertise a confirmed
  // server inbox path matching the current thread, never synthesize a deal ID.
  const dealPath = thread.booking_id && row.booking_id === thread.booking_id &&
    row.deal_path === `/deals/${encodeURIComponent(thread.booking_id)}` ? row.deal_path : null;
  return {
    scope, conversationId: thread.conversation_id, eventTitle: row.event_title,
    customerName: row.customer_org, supplierName: row.supplier_org,
    preOffer: row.booking_id === null && thread.booking_id === null &&
      row.request_status === "RequestSent" && thread.request_status === "RequestSent",
    canWrite: isWriteRole(member.role) && row.can_write === true && thread.can_write === true,
    bookingId: thread.booking_id, dealPath, messages: thread.messages,
  };
}

export function RequestConversationPanel({ role, requestId }: { role: ConversationRole; requestId: string }) {
  const inboxHref = `/cabinet/${role}/messages`;
  const [view, setView] = useState<View>({ kind: "loading" });
  const [refresh, setRefresh] = useState(0);
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState("");
  const [notice, setNotice] = useState("");
  const scopeRef = useRef<Scope | null>(null);
  const generation = useRef(0);
  const readAbort = useRef<AbortController | null>(null);
  const sendReadAbort = useRef<AbortController | null>(null);
  const pending = useRef<Attempt | null>(null);
  const sendLock = useRef<symbol | null>(null);

  const clearPrivateState = useCallback((kind: "changed" | "unavailable") => {
    generation.current++;
    readAbort.current?.abort();
    sendReadAbort.current?.abort();
    scopeRef.current = null;
    pending.current = null;
    sendLock.current = null;
    setDraft("");
    setSending(false);
    setSendError("");
    setNotice("");
    setView({ kind });
  }, []);

  useEffect(() => {
    const token = getToken(), orgId = getActiveOrg();
    const next = token && orgId ? { token, orgId } : null;
    if (scopeRef.current && (!next || !sameScope(scopeRef.current, next))) {
      clearPrivateState("changed");
    }
    const sequence = ++generation.current;
    if (!token) { setView({ kind: "guest" }); return; }
    if (!next || !isConversationEntityId(requestId)) {
      setView({ kind: "unavailable" }); return;
    }
    scopeRef.current = next;
    const controller = new AbortController();
    readAbort.current = controller;
    setView({ kind: "loading" });
    void loadApproved(next, role, requestId, controller.signal).then(data => {
      if (controller.signal.aborted || generation.current !== sequence) return;
      if (!currentScope(next)) { clearPrivateState("changed"); return; }
      setView({ kind: "ready", data });
    }).catch(error => {
      if (controller.signal.aborted || generation.current !== sequence) return;
      if (error instanceof ScopeChanged || !currentScope(next)) clearPrivateState("changed");
      else if (denied(error)) clearPrivateState("unavailable");
      else setView({ kind: "error", message: readError(error) });
    });
    return () => controller.abort();
  }, [role, requestId, refresh, clearPrivateState]);

  useEffect(() => {
    const check = () => {
      if (scopeRef.current && !currentScope(scopeRef.current)) clearPrivateState("changed");
    };
    window.addEventListener("storage", check);
    window.addEventListener("focus", check);
    document.addEventListener("visibilitychange", check);
    return () => {
      window.removeEventListener("storage", check);
      window.removeEventListener("focus", check);
      document.removeEventListener("visibilitychange", check);
      generation.current++;
      readAbort.current?.abort();
      sendReadAbort.current?.abort();
      sendLock.current = null;
    };
  }, [clearPrivateState]);

  const data = view.kind === "ready" && currentScope(view.data.scope) ? view.data : null;
  const attemptMatches = (a: Attempt | null, current: Approved, body: string) => Boolean(a &&
    sameScope(a.scope, current.scope) && a.conversationId === current.conversationId &&
    a.requestId === requestId && a.body === body);
  const retrying = data ? attemptMatches(pending.current, data, draft.trim()) : false;
  const canCompose = Boolean(data && data.canWrite && (data.preOffer || (retrying && data.bookingId)));

  async function sendMessage() {
    if (!data || !canCompose || sendLock.current) return;
    const body = draft.trim();
    if (!body || body.length > 8000) return;
    if (!currentScope(data.scope)) { clearPrivateState("changed"); return; }
    const sequence = generation.current;
    const scope = data.scope;
    const lock = Symbol();
    sendLock.current = lock;
    const controller = new AbortController();
    sendReadAbort.current = controller;
    setSending(true);
    setSendError("");
    setNotice("");
    const wasPending = attemptMatches(pending.current, data, body);
    let posting = false;

    try {
      // Check the real workspace/row and detail again at the point of sending.
      // A newly attached offer blocks new sends here, but an explicit retry of
      // the same unacknowledged intent may still use its original key/thread.
      const fresh = await loadApproved(scope, role, requestId, controller.signal);
      if (generation.current !== sequence) return;
      assertScope(scope, controller.signal);
      if (fresh.conversationId !== data.conversationId || !fresh.canWrite) throw new Unavailable();
      setView({ kind: "ready", data: fresh });
      if (!fresh.preOffer && !(wasPending && fresh.bookingId)) {
        setNotice("Условия заявки изменились. Черновик не отправлен.");
        return;
      }
      if (!attemptMatches(pending.current, fresh, body)) {
        pending.current = { scope, conversationId: fresh.conversationId, requestId, body, key: crypto.randomUUID() };
      }
      const key = pending.current!.key;
      assertScope(scope);
      posting = true;
      const result = await api<{ id?: string }>(`/requests/${encodeURIComponent(requestId)}/messages`, {
        method: "POST", body: JSON.stringify({ body, idempotency_key: key }),
      });
      if (generation.current !== sequence) return;
      if (!currentScope(scope)) { clearPrivateState("changed"); return; }
      if (!isConversationEntityId(result?.id)) throw new Error("Отправка сообщения не подтверждена. Повторите отправку.");
      pending.current = null;
      setDraft("");
      setNotice("Сообщение отправлено.");
      setRefresh(value => value + 1);
    } catch (error) {
      if (generation.current !== sequence) return;
      if (error instanceof ScopeChanged || !currentScope(scope)) clearPrivateState("changed");
      // A denied fresh read invalidates the visible thread, including scope 409.
      // A POST 409 is a server idempotency conflict; retain the draft/key, never
      // silently make another logical send.
      else if ((!posting && denied(error)) || error instanceof Unavailable ||
        (error instanceof ApiError && [401, 403, 404].includes(error.status))) clearPrivateState("unavailable");
      else setSendError(error instanceof ApiError ? error.message : "Отправка не подтверждена. Повторите отправку.");
    } finally {
      if (sendLock.current === lock) {
        sendLock.current = null;
        setSending(false);
      }
    }
  }

  const changed = view.kind === "changed" || (view.kind === "ready" && !data);
  return (
    <main className={styles.root} data-testid="request-conversation">
      <p className="kicker">Центр сообщений</p>
      <h1>Диалог по заявке</h1>
      <p><Link className="btn secondary" href={inboxHref}>К сообщениям</Link></p>
      {view.kind === "guest" && <p><Link className="btn" href={loginHref(requestConversationHref(role, requestId))}>Войти</Link></p>}
      {view.kind === "loading" && <p role="status">Загрузка диалога…</p>}
      {changed && <div role="alert"><p>Рабочее пространство изменилось. Повторите загрузку диалога.</p><button type="button" className="btn secondary" onClick={() => setRefresh(value => value + 1)}>Повторить загрузку диалога</button></div>}
      {view.kind === "unavailable" && <p role="alert">Диалог недоступен в выбранном рабочем пространстве.</p>}
      {view.kind === "error" && <div><p role="alert">{view.message}</p><button type="button" className="btn secondary" onClick={() => setRefresh(value => value + 1)}>Повторить загрузку диалога</button></div>}
      {notice && !changed && <p role="status">{notice}</p>}
      {data && (
        <section className={`card ${styles.thread}`} aria-label="Переписка">
          <header className={styles.heading}>
            <div>
              <h2>{data.eventTitle || "Событие"}</h2>
              <p className="timeline">{data.customerName} ↔ {data.supplierName}</p>
              <p className="timeline">{data.bookingId ? "Сделка создана" : "Диалог по заявке · сделка ещё не создана"}</p>
            </div>
            <button type="button" className="btn secondary" disabled={sending} onClick={() => setRefresh(value => value + 1)}>Обновить диалог</button>
          </header>
          {data.bookingId && (data.dealPath
            ? <p><Link className="btn" href={data.dealPath}>Открыть комнату сделки</Link></p>
            : <p className="timeline">Сделка создана. Обновите диалог, чтобы получить ссылку.</p>)}
          <ol className={styles.history} aria-label="История сообщений">
            {data.messages.map(message => (
              <li key={message.id} className={`msg ${message.kind === "system" ? "system" : "chat"} ${message.author_org_id === data.scope.orgId ? styles.own : ""}`}>
                <div className={styles.byline}>
                  <strong>{message.kind === "system" ? "Система" : message.attribution_status === "attributed" && message.author_name ? message.author_name : "Участник"}</strong>
                  {message.created_at && <time dateTime={message.created_at}>{formatWhen(message.created_at)}</time>}
                </div>
                <p>{message.body}</p>
              </li>
            ))}
          </ol>
          {data.messages.length === 0 && <p className="timeline">Сообщений пока нет.</p>}
          {canCompose ? (
            <form className={styles.compose} onSubmit={event => { event.preventDefault(); void sendMessage(); }}>
              <label htmlFor="request-message-body">Сообщение</label>
              <textarea id="request-message-body" value={draft} rows={3} maxLength={8000} disabled={sending}
                onChange={event => {
                  const text = event.target.value;
                  if (pending.current?.body !== text.trim()) pending.current = null;
                  setDraft(text); setSendError(""); setNotice("");
                }} />
              {!data.preOffer && retrying && <p className="timeline">Сделка создана. Можно повторить подтверждение отправки прежнего сообщения.</p>}
              {sendError && <p role="alert">{sendError}</p>}
              <button type="submit" disabled={sending || !draft.trim()}>{sending ? "Отправляем…" : retrying ? "Повторить отправку" : "Отправить"}</button>
            </form>
          ) : (
            <>
              {!data.canWrite ? <p className="timeline">Только просмотр: отправка сообщений недоступна.</p>
                : !data.bookingId ? <p className="timeline">Отправка по этой заявке недоступна.</p> : null}
              {draft && <label>Неотправленный черновик<textarea readOnly value={draft} rows={3} /></label>}
            </>
          )}
        </section>
      )}
    </main>
  );
}
