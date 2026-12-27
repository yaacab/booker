"use client";

import Link from "next/link";
import { Suspense, useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { api, ApiError } from "@/lib/api";
import { ProfileMedia } from "@/components/ProfileMedia";
import { FavoriteToggle } from "@/components/FavoriteToggle";
import { categoryLabel, CATEGORY } from "@/lib/copy";
import { guestsLabel } from "@/lib/format";
import styles from "./compare-date.module.css";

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
  availability_on_date?: "published_open" | "unknown";
  media_url?: string | null;
};

const fieldLabels: Record<string, string> = {
  city: "Город", category: "Категория", verified: "Проверка профиля", capacity: "Вместимость",
  honorarium_hint: "Стоимость", formats: "Форматы", travel_ok: "Выезд", district: "Район",
  metro: "Метро", hall_count: "Залы", review_count: "Отзывы", availability_on_date: "Доступность на дату",
};

function comparisonFields(type: string, fields: string[], details?: string[], includeAvailability = false) {
  const legacy = ["city", "category", "verified", "honorarium_hint"];
  if (type === "venue") legacy.push("capacity");
  const allowed = type === "artist" ? ["formats", "travel_ok"] : ["district", "metro", "hall_count"];
  allowed.push("review_count");
  if (includeAvailability) allowed.push("availability_on_date");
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
  if (field === "availability_on_date") return column.availability_on_date === "published_open" ? "Есть опубликованное окно" : null;
  if (field === "city" || field === "capacity" || field === "honorarium_hint") return column[field];
  return null;
}

function isCalendarDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split("-").map(Number);
  if (year < 1 || month < 1 || month > 12) return false;
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return day >= 1 && day <= days[month - 1];
}

function CompareInner() {
  const params = useSearchParams();
  const targetType = (params.get("type") || "artist").toLowerCase();
  const idsParam = params.get("ids") || "";
  const dates = params.getAll("date");
  const date = dates.length ? dates[0] : null;
  const invalidDate = dates.length > 1 || (date !== null && !isCalendarDate(date));
  // Each exact selection has its own read state. A late or previously loaded
  // response for another date must never be rendered under this selection.
  return <CompareSelection key={JSON.stringify([targetType, idsParam, dates])} targetType={targetType} idsParam={idsParam} date={date} invalidDate={invalidDate} query={params.toString()} />;
}

function CompareSelection({ targetType, idsParam, date, invalidDate, query }: {
  targetType: string; idsParam: string; date: string | null; invalidDate: boolean; query: string;
}) {
  const router = useRouter();
  const ids = idsParam.split(",").map((s) => s.trim()).filter(Boolean);
  const validSelection = ids.length >= 2 && ids.length <= 4 && new Set(ids).size === ids.length && ["artist", "venue"].includes(targetType);
  const [dateInput, setDateInput] = useState(invalidDate ? "" : date || "");
  const [dateInputError, setDateInputError] = useState("");
  const [availabilityConfirmed, setAvailabilityConfirmed] = useState(false);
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
    setAvailabilityConfirmed(false);
    if (!validSelection) {
      setReady(true);
      setError("Выберите от 2 до 4 разных артистов или площадок в избранном.");
      return;
    }
    if (invalidDate) {
      setReady(true);
      setError("");
      return;
    }
    let cancelled = false;
    const controller = new AbortController();
    setReady(false);
    setError("");
    const requested = new URLSearchParams({ target_type: targetType, ids: ids.join(",") });
    if (date !== null) requested.set("date", date);
    api<{ fields: string[]; detail_fields?: string[]; columns: CompareColumn[]; note?: string; availability_date?: string }>(
      `/compare?${requested.toString()}`, { signal: controller.signal },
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
        const hasAvailability = date !== null && data.availability_date === date
          && Array.isArray(data.detail_fields) && data.detail_fields.includes("availability_on_date");
        setAvailabilityConfirmed(hasAvailability);
        setFields(comparisonFields(targetType, data.fields || [], data.detail_fields, hasAvailability));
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
  }, [targetType, idsParam, date, invalidDate, validSelection, retry]);

  const profileHref = (id: string) => `/${targetType === "venue" ? "venues" : "artists"}/${id}`;
  function changeDate(next: string | null) {
    if (next !== null && !isCalendarDate(next)) {
      setDateInputError("Укажите корректную дату.");
      return;
    }
    const updated = new URLSearchParams(query);
    updated.delete("date");
    if (next !== null) updated.set("date", next);
    router.push(`/compare?${updated.toString()}`, { scroll: false });
  }

  return (
    <main className="compare-reference catalog-reference page-enter">
      <Link className="profile-back" href="/cabinet/customer/favorites">← К избранному</Link>
      <header className="compare-heading"><div><h1>Сравнение кандидатов</h1><p>Сравните профили и выберите тех, кто лучше всего подходит вашему событию.</p></div><p className="compare-heading-note">Разные таланты.<br />Одно большое событие.</p></header>
      {validSelection ? <form className={styles.dateForm} onSubmit={event => { event.preventDefault(); changeDate(dateInput); }}>
        <div className={styles.dateControls}>
          <label>Дата события (МСК)<input type="date" value={dateInput} onChange={event => { setDateInput(event.target.value); setDateInputError(""); }} /></label>
          <button className="btn" type="submit" disabled={!dateInput || (!invalidDate && dateInput === date)}>Проверить дату</button>
          {date !== null ? <button type="button" className="btn secondary" onClick={() => changeDate(null)}>Сбросить дату</button> : null}
        </div>
        {date !== null && !invalidDate ? <p><strong>Выбранная дата сравнения: {date.split("-").reverse().join(".")} (МСК).</strong>{dateInput !== date ? " Нажмите «Проверить дату», чтобы обновить сравнение." : ""}</p> : null}
        <p>День по Москве. Опубликованное окно не гарантирует бронь; отсутствие данных не означает занятость.</p>
        {invalidDate || dateInputError ? <p role="alert">{dateInputError || "Некорректная дата в ссылке. Укажите дату заново или сбросьте её."}</p> : null}
      </form> : null}
      {!invalidDate && !ready ? <div className="saved-collection-grid" role="status" aria-label="Загрузка сравнения"><div className="skeleton" /><div className="skeleton" /><div className="skeleton" /></div> : null}
      {!invalidDate && ready && !error && date !== null && !availabilityConfirmed && columns.length ? <p className={styles.dateNotice} role="status">Не удалось подтвердить доступность на выбранную дату. Остальные данные сравнения доступны ниже.</p> : null}
      {ready && error ? <article className="card saved-empty-state"><span className="saved-empty-icon" aria-hidden="true">⇄</span><h2>{readError ? "Не удалось загрузить сравнение" : "Кого сравним?"}</h2><p role="alert">{error}</p><div className="saved-empty-actions">{readError ? <button type="button" className="btn" onClick={() => setRetry((value) => value + 1)}>Повторить загрузку сравнения</button> : <><Link className="btn" href="/cabinet/customer/favorites">Выбрать из избранного</Link><Link className="btn secondary" href="/search">Открыть каталог</Link></>}</div></article> : null}
      {!invalidDate && ready && !error && columns.length > 0 ? <div className="compare-layout">
        <aside className="compare-categories"><p>Подобрать ещё</p><nav aria-label="Найти кандидатов по категории">{Object.entries(CATEGORY).map(([code, label]) => <Link key={code} href={`/search?${new URLSearchParams({ category: code, kind: code === "venue" ? "venue" : "artist" }).toString()}`} className={columns.some((column) => column.category === code) ? "is-active" : undefined}><span aria-hidden="true">{code === "venue" ? "⌂" : code === "dj" ? "♫" : code === "photo" ? "◎" : "◇"}</span>{label}</Link>)}</nav></aside>
        <div className="compare-results">
          <p className="compare-scroll-hint" id="compare-scroll-hint">Прокрутите таблицу по горизонтали, чтобы увидеть всех кандидатов.</p>
          <div className="compare-table-scroll" aria-describedby="compare-scroll-hint" tabIndex={0} role="region" aria-label="Таблица сравнения кандидатов"><table className="compare-table" style={{ minWidth: `var(--compare-min-width, ${135 + columns.length * 210}px)` }}><caption className="catalog-sr-only">Публичные сведения о выбранных кандидатах</caption><thead><tr><th scope="col" className="compare-row-label">{columns.length} кандидата</th>{columns.map((column) => <th scope="col" key={column.id}><div className="compare-profile-heading"><div className="compare-profile-media"><Link href={profileHref(column.id)} aria-label={`Открыть профиль: ${column.name}`}><ProfileMedia src={column.media_url} name={column.name} compact /></Link><FavoriteToggle compact className="catalog-card-favorite" targetType={targetType === "venue" ? "venue" : "artist"} targetId={column.id} /></div><Link className="compare-profile-name" href={profileHref(column.id)}>{column.name}</Link><span className="compare-profile-category">{categoryLabel(column.category)}</span></div></th>)}</tr></thead><tbody>{fields.map((field) => <tr key={field}><th scope="row">{fieldLabels[field]}</th>{columns.map((column) => {
          const raw = comparisonValue(column, field);
          const unknown = raw === null || raw === undefined || raw === "" || raw === "неизвестно";
          const placeholder = field === "availability_on_date" ? "Нет подтверждённых данных" : ["formats", "travel_ok", "district", "metro"].includes(field) ? "Не указано" : "Нет данных";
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
