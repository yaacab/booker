"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { api, ApiError, getActiveOrg, getToken } from "@/lib/api";
import { loginHref } from "@/lib/next";
import { formatWhen } from "@/lib/format";
import { STATUS_LABEL } from "@/lib/status";
import { RequestConversationPanel } from "./RequestConversationPanel";
import { isConversationEntityId, requestConversationHref, type ConversationRole } from "@/lib/requestConversation";

type InboxItem = {
  conversation_id: string;
  request_id: string;
  viewer_org_id: string;
  viewer_side: string;
  booking_id: string | null;
  booking_status: string | null;
  event_title: string;
  customer_org: string;
  supplier_org: string;
  deal_path: string | null;
  unread_count: number;
  last_message: { body: string; kind: string; created_at?: string | null } | null;
};

export function MessagesHubClient({ role, requestId }: { role: ConversationRole; requestId?: string | string[] }) {
  if (requestId !== undefined) {
    const id = typeof requestId === "string" ? requestId : "";
    return <RequestConversationPanel key={`${role}:${id}`} role={role} requestId={id} />;
  }
  return <MessagesInboxList role={role} />;
}

type InboxScope = { token: string | null; org: string | null };
type InboxRead = { scope: InboxScope; href: string; retry: number; items: InboxItem[]; error: string };
const matchesInboxStorage = (scope: InboxScope) => getToken() === scope.token && getActiveOrg() === scope.org;

function MessagesInboxList({ role }: { role: ConversationRole }) {
  const backHref = `/cabinet/${role}`;
  const [scope, setScope] = useState<InboxScope | null>(null);
  const scopeRef = useRef<InboxScope | null>(null);
  const [read, setRead] = useState<InboxRead | null>(null);
  const [retry, setRetry] = useState(0);

  const syncScope = useCallback(() => {
    const next = { token: getToken(), org: getActiveOrg() };
    if (scopeRef.current && scopeRef.current.token === next.token && scopeRef.current.org === next.org) return;
    // Discard visible data and invalidate in-flight reads as one scope change.
    scopeRef.current = next;
    setRead(null);
    setScope(next);
  }, []);

  useEffect(() => {
    syncScope();
    window.addEventListener("storage", syncScope);
    window.addEventListener("focus", syncScope);
    document.addEventListener("visibilitychange", syncScope);
    return () => {
      window.removeEventListener("storage", syncScope);
      window.removeEventListener("focus", syncScope);
      document.removeEventListener("visibilitychange", syncScope);
    };
  }, [syncScope]);

  useEffect(() => {
    if (!scope?.token) return;
    if (!matchesInboxStorage(scope)) { syncScope(); return; }
    const controller = new AbortController();
    const valid = () => !controller.signal.aborted && scopeRef.current === scope && matchesInboxStorage(scope);
    // api reads the same current storage synchronously when constructing headers.
    void api<{ items: InboxItem[] }>("/messages/inbox", { signal: controller.signal, cache: "no-store" })
      .then(data => {
        if (valid()) setRead({ scope, href: backHref, retry, items: data.items || [], error: "" });
        else if (!controller.signal.aborted && scopeRef.current === scope) syncScope();
      })
      .catch((e: Error) => {
        if (valid()) setRead({ scope, href: backHref, retry, items: [], error: e instanceof ApiError ? e.message : "Не удалось загрузить сообщения" });
        else if (!controller.signal.aborted && scopeRef.current === scope) syncScope();
      });
    return () => controller.abort();
  }, [scope, backHref, retry, syncScope]);

  // Browser storage is only available after hydration; the first markup must match SSR.
  if (!scope || !matchesInboxStorage(scope)) {
    return (
      <main>
        <p className="kicker">Букер</p>
        <h1>Сообщения</h1>
        <p role="status">Загрузка…</p>
      </main>
    );
  }
  if (!scope.token) {
    return (
      <main>
        <p className="kicker">Букер</p>
        <h1>Сообщения</h1>
        <p>
          <Link className="btn" href={loginHref(backHref)}>
            Войти
          </Link>
        </p>
      </main>
    );
  }

  // Never render a response from another scope, role or retry attempt, even
  // during the render before React runs the new read effect.
  const current = read?.scope === scope && read.href === backHref && read.retry === retry ? read : null;
  const ready = current !== null;
  const items = current?.items ?? [];
  const error = current?.error ?? "";

  return (
    <main>
      <p className="kicker">Центр сообщений</p>
      <h1>Сообщения</h1>
      <p className="timeline">Все обсуждения и договорённости по вашим событиям.</p>
      <p>
        <Link className="btn secondary" href={backHref}>
          К кабинету
        </Link>
      </p>
      {!ready ? <p role="status">Загрузка…</p> : null}
      {error ? (
        <div>
          <p role="alert" style={{ color: "var(--danger)" }}>{error}</p>
          <button type="button" className="btn secondary" onClick={() => { syncScope(); setRetry((value) => value + 1); }}>
            Повторить загрузку сообщений
          </button>
        </div>
      ) : null}
      {ready && !error && items.length === 0 ? (
        <article className="card empty" style={{ marginTop: 16 }}>
          <h2>Пока тихо</h2>
          <p>Когда появится диалог по заявке или сделке, он будет здесь.</p>
        </article>
      ) : null}
      <div className="inbox-list" style={{ marginTop: 16 }}>
        {items.map((it) => {
          const statusLabel = it.booking_status
            ? Object.hasOwn(STATUS_LABEL, it.booking_status) ? STATUS_LABEL[it.booking_status] : "Статус уточняется"
            : null;
          const dealPath = it.booking_id && it.deal_path === `/deals/${encodeURIComponent(it.booking_id)}`
            ? it.deal_path : null;
          const requestPath = !it.booking_id && isConversationEntityId(it.request_id) &&
            Boolean(scope.org) && it.viewer_org_id === scope.org &&
            it.viewer_side === (role === "customer" ? "customer" : "supplier")
            ? requestConversationHref(role, it.request_id) : null;
          return (
            <article className="card inbox-row" key={it.conversation_id}>
              <h2>{it.event_title || (it.booking_id ? "Сделка" : "Диалог по заявке")}</h2>
              <p className="timeline">
                {it.customer_org} ↔ {it.supplier_org}{statusLabel ? ` · ${statusLabel}` : ""}
              </p>
              {!it.booking_id && <p className="timeline">Диалог по заявке · сделка ещё не создана</p>}
              {it.last_message ? <p>{it.last_message.body}</p> : <p>Нет сообщений</p>}
              {!it.booking_id && (
                <>
                  {it.last_message?.created_at && (
                    <p className="timeline"><time dateTime={it.last_message.created_at}>{formatWhen(it.last_message.created_at)}</time></p>
                  )}
                  <p className="timeline">Непрочитанных: {it.unread_count}</p>
                </>
              )}
              {dealPath ? (
                <Link className="btn" href={dealPath}>Открыть переписку</Link>
              ) : requestPath ? (
                <Link className="btn" href={requestPath}>Открыть диалог</Link>
              ) : (
                <p className="timeline">Ссылка на переписку пока недоступна.</p>
              )}
            </article>
          );
        })}
      </div>
    </main>
  );
}
