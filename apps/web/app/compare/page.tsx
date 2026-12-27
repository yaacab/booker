"use client";

import Link from "next/link";
import { Suspense, useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import { api, ApiError } from "@/lib/api";
import { ProfileMedia } from "@/components/ProfileMedia";
import { FavoriteToggle } from "@/components/FavoriteToggle";
import { categoryLabel, CATEGORY } from "@/lib/copy";
import { guestsLabel } from "@/lib/format";

type CompareColumn = {
  id: string;
  name: string;
  city: string;
  category: string;
  verified: boolean;
  capacity: number | string | null;
  honorarium_hint: string;
  formats?: string[];
  travel_ok?: boolean | null;
  district?: string | null;
  metro?: string | null;
  hall_count?: number;
  review_count?: number;
  show_rating?: boolean;
  average_rating?: number;
  media_url?: string | null;
};

const fieldLabels: Record<string, string> = {
  city: "Город", category: "Категория", verified: "Проверка профиля", capacity: "Вместимость",
  honorarium_hint: "Стоимость", formats: "Форматы", travel_ok: "Выезд", district: "Район",
  metro: "Метро", hall_count: "Залы", review_count: "Отзывы",
};

function comparisonFields(type: string, fields: string[], details?: string[]) {
  const legacy = ["city", "category", "verified", "honorarium_hint"];
  if (type === "venue") legacy.push("capacity");
  const allowed = type === "artist" ? ["formats", "travel_ok"] : ["district", "metro", "hall_count"];
  allowed.push("review_count");
  return [
    ...new Set(fields.filter(field => legacy.includes(field))),
    ...allowed.filter(field => Array.isArray(details) && details.includes(field)),
  ];
}

const reviewPlural = new Intl.PluralRules("ru");

function reviewLabel(column: CompareColumn) {
  const count = column.review_count;
  if (typeof count !== "number" || !Number.isSafeInteger(count) || count < 0) return null;
  const plural = reviewPlural.select(count);
  const label = count + " " + (plural === "one" ? "отзыв" : plural === "few" ? "отзыва" : "отзывов");
  if (count === 0) return label;
  if (count < 10) return label + " · оценка после 10";
  const average = column.average_rating;
  return column.show_rating === true && typeof average === "number" && average >= 1 && average <= 5
    ? label + " · " + average.toLocaleString("ru-RU") + "/5"
    : label;
}

function comparisonValue(column: CompareColumn, field: string) {
  if (field === "category") return column.category && column.category !== "неизвестно" ? categoryLabel(column.category) : null;
  if (field === "verified") {
    if (typeof column.verified !== "boolean") return null;
    return column.verified ? "Подтверждён" : "Не подтверждён";
  }
  if (field === "capacity" && typeof column.capacity === "number") return `До ${guestsLabel(column.capacity)}`;
  if (field === "formats") {
    return Array.isArray(column.formats)
      ? column.formats.filter(item => typeof item === "string" && item.trim()).join(", ") || null
      : null;
  }
  if (field === "travel_ok") {
    if (typeof column.travel_ok !== "boolean") return null;
    return column.travel_ok ? "Да" : "Нет";
  }
  if (field === "district" || field === "metro") {
    const text = column[field];
    return typeof text === "string" ? text.trim() || null : null;
  }
  if (field === "hall_count") {
    const count = column.hall_count;
    return typeof count === "number" && Number.isSafeInteger(count) && count >= 0 ? count : null;
  }
  if (field === "review_count") return reviewLabel(column);
  if (field === "city" || field === "capacity" || field === "honorarium_hint") return column[field];
  return null;
}

function CompareInner() {
  const params = useSearchParams();
  const targetType = (params.get("type") || "artist").toLowerCase();
  const idsParam = params.get("ids") || "";
  const ids = idsParam.split(",").map((s) => s.trim()).filter(Boolean);
  const [error, setError] = useState("");
  const [fields, setFields] = useState<string[]>([]);
  const [columns, setColumns] = useState<CompareColumn[]>([]);
  const [note, setNote] = useState("");
  const [ready, setReady] = useState(false);
  const [readError, setReadError] = useState(false);
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    setReadError(false);
    setColumns([]);
    setFields([]);
    setNote("");
    if (ids.length < 2 || ids.length > 4 || new Set(ids).size !== ids.length || !["artist", "venue"].includes(targetType)) {
      setReady(true);
      setError("Выберите от 2 до 4 разных артистов или площадок в избранном.");
      return;
    }
    let cancelled = false;
    const controller = new AbortController();
    setReady(false);
    setError("");
    api<{ fields: string[]; detail_fields?: string[]; columns: CompareColumn[]; note?: string }>(
      `/compare?target_type=${encodeURIComponent(targetType)}&ids=${encodeURIComponent(ids.join(","))}`,
      { signal: controller.signal },
    )
      .then(async (data) => {
        if (cancelled) return;
        const enriched = await Promise.all((data.columns || []).map(async (column) => {
          try {
            const profile = await api<{ media_url?: string | null }>(`/${targetType === "artist" ? "artists" : "venues"}/${encodeURIComponent(column.id)}`, { signal: controller.signal });
            return { ...column, media_url: profile.media_url };
          } catch { return column; }
        }));
        if (cancelled) return;
        setFields(comparisonFields(targetType, data.fields || [], data.detail_fields));
        setColumns(enriched);
        setNote((data.note || "").replace("серверный ориентир", "предварительный ориентир"));
        setError("");
      })
      .catch((e: Error) => {
        if (!cancelled) {
          setReadError(!(e instanceof ApiError && [400, 404].includes(e.status)));
          setError(e instanceof ApiError ? e.message : "Не удалось загрузить сравнение");
        }
      })
      .finally(() => {
        if (!cancelled) setReady(true);
      });
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [targetType, idsParam, retry]);

  const profileHref = (id: string) => `/${targetType === "venue" ? "venues" : "artists"}/${id}`;

  return (
    <main className="compare-reference catalog-reference page-enter">
      <Link className="profile-back" href="/cabinet/customer/favorites">← К избранному</Link>
      <header className="compare-heading"><div><h1>Сравнение кандидатов</h1><p>Сравните профили и выберите тех, кто лучше всего подходит вашему событию.</p></div><p className="compare-heading-note">Разные таланты.<br />Одно большое событие.</p></header>
      {!ready ? <div className="saved-collection-grid" role="status" aria-label="Загрузка сравнения"><div className="skeleton" /><div className="skeleton" /><div className="skeleton" /></div> : null}
      {ready && error ? <article className="card saved-empty-state"><span className="saved-empty-icon" aria-hidden="true">⇄</span><h2>{readError ? "Не удалось загрузить сравнение" : "Кого сравним?"}</h2><p role="alert">{error}</p><div className="saved-empty-actions">{readError ? <button type="button" className="btn" onClick={() => setRetry((value) => value + 1)}>Повторить загрузку сравнения</button> : <><Link className="btn" href="/cabinet/customer/favorites">Выбрать из избранного</Link><Link className="btn secondary" href="/search">Открыть каталог</Link></>}</div></article> : null}
      {ready && !error && columns.length > 0 ? <div className="compare-layout">
        <aside className="compare-categories"><p>Подобрать ещё</p><nav aria-label="Найти кандидатов по категории">{Object.entries(CATEGORY).map(([code, label]) => <Link key={code} href={`/search?${new URLSearchParams({ category: code, kind: code === "venue" ? "venue" : "artist" }).toString()}`} className={columns.some((column) => column.category === code) ? "is-active" : undefined}><span aria-hidden="true">{code === "venue" ? "⌂" : code === "dj" ? "♫" : code === "photo" ? "◎" : "◇"}</span>{label}</Link>)}</nav></aside>
        <div className="compare-results">
          <p className="compare-scroll-hint" id="compare-scroll-hint">Прокрутите таблицу по горизонтали, чтобы увидеть всех кандидатов.</p>
          <div className="compare-table-scroll" aria-describedby="compare-scroll-hint" tabIndex={0} role="region" aria-label="Таблица сравнения кандидатов"><table className="compare-table" style={{ minWidth: `var(--compare-min-width, ${135 + columns.length * 210}px)` }}><caption className="catalog-sr-only">Публичные сведения о выбранных кандидатах</caption><thead><tr><th scope="col" className="compare-row-label">{columns.length} кандидата</th>{columns.map((column) => <th scope="col" key={column.id}><div className="compare-profile-heading"><div className="compare-profile-media"><Link href={profileHref(column.id)} aria-label={`Открыть профиль: ${column.name}`}><ProfileMedia src={column.media_url} name={column.name} compact /></Link><FavoriteToggle compact className="catalog-card-favorite" targetType={targetType === "venue" ? "venue" : "artist"} targetId={column.id} /></div><Link className="compare-profile-name" href={profileHref(column.id)}>{column.name}</Link><span className="compare-profile-category">{categoryLabel(column.category)}</span></div></th>)}</tr></thead><tbody>{fields.map((field) => <tr key={field}><th scope="row">{fieldLabels[field]}</th>{columns.map((column) => {
          const raw = comparisonValue(column, field);
          const unknown = raw === null || raw === undefined || raw === "" || raw === "неизвестно";
          const placeholder = ["formats", "travel_ok", "district", "metro"].includes(field) ? "Не указано" : "Нет данных";
          const value = unknown ? placeholder : String(raw);
          return <td key={`${column.id}-${field}`} className={`${unknown ? "is-unknown" : ""}${field === "honorarium_hint" ? " compare-price-cell" : ""}`}>{field === "verified" && column.verified === true ? <span className="compare-verified"><span aria-hidden="true">✓</span>{value}</span> : value}</td>;
        })}</tr>)}</tbody><tfoot><tr><th scope="row"><span className="catalog-sr-only">Выбрать кандидата</span></th>{columns.map((column) => <td key={column.id}><Link className="btn" href={profileHref(column.id)}>Открыть профиль <span aria-hidden="true">↗</span></Link></td>)}</tr></tfoot></table></div>{note ? <p className="compare-note">{note}</p> : null}</div>
      </div> : null}
    </main>
  );
}

export default function ComparePage() {
  return (
    <Suspense fallback={<main className="compare-reference"><h1>Сравнение кандидатов</h1><p>Загрузка…</p></main>}>
      <CompareInner />
    </Suspense>
  );
}
