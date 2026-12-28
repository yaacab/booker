"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { api, ApiError, getActiveOrg, getToken } from "@/lib/api";
import { loginHref } from "@/lib/next";
import { formatWhen } from "@/lib/format";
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

function MessagesInboxList({ role }: { role: ConversationRole }) {
  const backHref = `/cabinet/${role}`;
  const [items, setItems] = useState<InboxItem[]>([]);
  const [error, setError] = useState("");
  const [ready, setReady] = useState(false);
  const [sessionChecked, setSessionChecked] = useState(false);
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    const token = getToken(), org = getActiveOrg();
    setSessionChecked(true);
    setItems([]);
    setError("");
    setReady(!token);
    if (!token) return;

    let cancelled = false;
    const controller = new AbortController();
    const sameScope = () => getToken() === token && getActiveOrg() === org;
    api<{ items: InboxItem[] }>("/messages/inbox", { signal: controller.signal })
      .then((data) => {
        if (cancelled) return;
        if (sameScope()) setItems(data.items || []);
        else setError("Рабочее пространство изменилось. Повторите загрузку сообщений.");
      })
      .catch((e: Error) => {
        if (!cancelled) setError(sameScope() && e instanceof ApiError ? e.message : "Не удалось загрузить сообщения");
      })
      .finally(() => {
        if (!cancelled) setReady(true);
      });
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [backHref, retry]);

  // Browser storage is only available after hydration; the first markup must match SSR.
  if (!sessionChecked) {
    return (
      <main>
        <p className="kicker">Букер</p>
        <h1>Сообщения</h1>
        <p role="status">Загрузка…</p>
      </main>
    );
  }
  if (!getToken()) {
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
          <button type="button" className="btn secondary" onClick={() => setRetry((value) => value + 1)}>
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
          const dealPath = it.booking_id && it.deal_path === `/deals/${encodeURIComponent(it.booking_id)}`
            ? it.deal_path : null;
          const requestPath = !it.booking_id && isConversationEntityId(it.request_id) &&
            Boolean(getActiveOrg()) && it.viewer_org_id === getActiveOrg() &&
            it.viewer_side === (role === "customer" ? "customer" : "supplier")
            ? requestConversationHref(role, it.request_id) : null;
          return (
            <article className="card inbox-row" key={it.conversation_id}>
              <h2>{it.event_title || (it.booking_id ? "Сделка" : "Диалог по заявке")}</h2>
              <p className="timeline">
                {it.customer_org} ↔ {it.supplier_org}{it.booking_status ? ` · ${it.booking_status}` : ""}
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
