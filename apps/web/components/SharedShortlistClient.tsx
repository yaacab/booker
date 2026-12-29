"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { api, ApiError } from "@/lib/api";
import { ProfileMedia } from "@/components/ProfileMedia";
import { FavoriteToggle } from "@/components/FavoriteToggle";
import { pluralRu } from "@/lib/format";
import styles from "./SharedShortlistClient.module.css";

type SharedItem = {
  target_id: string;
  name: string;
  city: string;
  summary: string;
  profile_path: string;
  media_url?: string | null;
};

type ReadResult = { token: string; attempt: number } & (
  | { status: "ready"; title: string; items: SharedItem[] }
  | { status: "retry" | "unavailable" }
);

export function SharedShortlistClient({ token }: { token: string }) {
  return <SharedShortlistView key={token} token={token} />;
}

function SharedShortlistView({ token }: { token: string }) {
  const [result, setResult] = useState<ReadResult | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [shareUrl, setShareUrl] = useState("");
  const [copiedToken, setCopiedToken] = useState("");
  const [copyError, setCopyError] = useState<{ token: string; message: string } | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    setShareUrl(`${window.location.origin}${window.location.pathname}`);
    setCopiedToken("");
    setCopyError(null);
    api<{ title: string; items: SharedItem[] }>(`/shared/${encodeURIComponent(token)}`, { cache: "no-store", signal })
      .then(async (data) => {
        const enriched = await Promise.all((data.items || []).map(async (item) => {
          if (!/^\/(artists|venues)\/[^/?#]+$/.test(item.profile_path)) return item;
          try {
            const profile = await api<{ media_url?: string | null }>(item.profile_path, { signal });
            return { ...item, media_url: profile.media_url };
          } catch { return item; }
        }));
        if (signal.aborted) return;
        setResult({ token, attempt, status: "ready", title: data.title || "Подборка", items: enriched });
      })
      .catch((error: unknown) => {
        if (signal.aborted) return;
        // A network/server error does not establish that a shared link was revoked.
        const transient = !(error instanceof ApiError) || error.status >= 500;
        setResult({ token, attempt, status: transient ? "retry" : "unavailable" });
      });
    return () => controller.abort();
  }, [token, attempt]);

  async function copyLink() {
    setCopyError(null);
    try {
      await navigator.clipboard.writeText(shareUrl);
      setCopiedToken(token);
    } catch { setCopyError({ token, message: "Не удалось скопировать. Выделите ссылку и скопируйте её вручную." }); }
  }

  // Never render the preceding token's items or an old attempt while a read is pending.
  if (!result || result.token !== token || result.attempt !== attempt) {
    return <main className={`shared-collection-reference ${styles.root}`}><p className="kicker">Совместная подборка</p><h1>Подбираем хорошие варианты</h1><div className="saved-collection-grid" aria-label="Загрузка подборки"><div className="skeleton" /><div className="skeleton" /><div className="skeleton" /></div></main>;
  }

  if (result.status !== "ready") {
    const transient = result.status === "retry";
    return <main className={`shared-collection-reference ${styles.root}`}><Link className="profile-back" href="/search">← В каталог</Link><article className="card saved-empty-state"><span className="saved-empty-icon" aria-hidden="true">↗</span><h1>{transient ? "Временно не удалось загрузить подборку" : "Подборка недоступна"}</h1><p role="alert">{transient ? "Попробуйте загрузить эту же подборку ещё раз." : "Ссылка недоступна. Попросите автора поделиться подборкой ещё раз."}</p>{transient ? <button className="btn" type="button" onClick={() => setAttempt(value => value + 1)}>Повторить загрузку подборки</button> : null}<Link className={`btn${transient ? " secondary" : ""}`} href="/search">Найти артистов и площадки</Link></article></main>;
  }

  const { title, items } = result;
  return (
    <main className={`shared-collection-reference catalog-reference page-enter ${styles.root}`}>
      <div className="shared-link-bar"><label>Ссылка на подборку<span><input value={shareUrl} readOnly aria-label="Ссылка на подборку" /><button type="button" onClick={() => void copyLink()} aria-label="Скопировать ссылку на подборку"><svg aria-hidden="true" viewBox="0 0 24 24"><rect x="8" y="4" width="12" height="14" rx="2" /><path d="M16 18v2a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V8a1 1 0 0 1 1-1h3" /></svg></button></span></label>{copiedToken === token ? <span className="shared-copy-status" role="status">Ссылка скопирована</span> : null}</div>
      {copyError?.token === token ? <p className="profile-error" role="alert">{copyError.message}</p> : null}
      <header className="shared-collection-heading"><div><p className="profile-eyebrow">Хорошие варианты — в одном месте</p><h1>{title}</h1><p>Посмотрите профили и выберите тех, кто подойдёт вашему событию.</p></div><div className="shared-start-event"><Link className="btn" href="/events/new">Создать своё событие <span aria-hidden="true">→</span></Link><p>Найдём артистов и площадки<br />под ваши задачи.</p></div></header>
      <div className="shared-collection-count"><strong>{items.length} {pluralRu(items.length, "вариант", "варианта", "вариантов")} в подборке</strong><span>Выбор начинается здесь</span></div>
      {items.length ? <div className="shared-collection-grid">{items.map((item) => {
        const targetType = item.profile_path.startsWith("/venues/") ? "venue" : "artist";
        return <article key={item.target_id} className="shared-profile-card"><div className="shared-profile-media"><Link href={item.profile_path} aria-label={`Открыть профиль: ${item.name}`}><ProfileMedia src={item.media_url} name={item.name} compact /></Link><FavoriteToggle compact className="catalog-card-favorite" targetType={targetType} targetId={item.target_id} /></div><div className={`shared-profile-content ${styles.cardContent}`}><h2><Link href={item.profile_path}>{item.name}</Link></h2>{item.summary ? <p>{item.summary}</p> : null}<div><span>{item.city}</span><Link href={item.profile_path}>Открыть профиль <span aria-hidden="true">↗</span></Link></div></div></article>;
      })}</div> : <article className="card saved-empty-state"><span className="saved-empty-icon" aria-hidden="true">♡</span><h2>Подборка пока пустая</h2><p>Пока автор добавляет варианты, вы можете посмотреть каталог.</p><Link className="btn" href="/search">Открыть каталог</Link></article>}
    </main>
  );
}
