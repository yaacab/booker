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
  availability_on_interval?: "published_open" | "unknown";
  guest_fit?: "recorded_fit" | "published_fit" | "unknown";
  media_url?: string | null;
};

const fieldLabels: Record<string, string> = {
  city: "Город", category: "Категория", verified: "Проверка профиля", capacity: "Вместимость",
  honorarium_hint: "Стоимость", formats: "Форматы", travel_ok: "Выезд", district: "Район",
  metro: "Метро", hall_count: "Залы", review_count: "Отзывы", availability_on_date: "Доступность на дату", availability_on_interval: "Доступность на время", guest_fit: "Зал на выбранное число гостей",
};

function comparisonFields(type: string, fields: string[], details?: string[], availabilityField: "availability_on_date" | "availability_on_interval" | "guest_fit" | null = null) {
  const legacy = ["city", "category", "verified", "honorarium_hint"];
  if (type === "venue") legacy.push("capacity");
  const allowed = type === "artist" ? ["formats", "travel_ok"] : ["district", "metro", "hall_count"];
  allowed.push("review_count");
  if (availabilityField) allowed.push(availabilityField);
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

function guestLabel(count: number): string {
  return `${count.toLocaleString("ru-RU")} ${count % 10 === 1 && count % 100 !== 11 ? "гостя" : "гостей"}`;
}

function comparisonValue(column: CompareColumn, field: string, guestCount: number | null, hasDate: boolean) {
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
  if (field === "availability_on_date" || field === "availability_on_interval") return column[field] === "published_open" ? "Есть опубликованное окно" : null;
  if (field === "guest_fit" && guestCount !== null) {
    if (hasDate && column.guest_fit === "published_fit") return `Есть опубликованное окно в зале на ${guestLabel(guestCount)}`;
    if (!hasDate && column.guest_fit === "recorded_fit") return `В карточке есть зал на ${guestLabel(guestCount)}`;
    return null;
  }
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

type Instant = { millisecond: number; micros: string; date: string; time: string };
type Interval = { startsAt: string; endsAt: string; start: Instant; end: Instant };

// Parse the API's explicit RFC3339 contract without Date's fractional truncation.
// Future Moscow dates use UTC+03:00; the browser's local timezone is irrelevant.
function parseInstant(value: string): Instant | null {
  const match = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,6}))?(Z|[+-]\d{2}:[0-5]\d)$/.exec(value);
  if (!match || !isCalendarDate(match[1]) || Number(match[2]) > 23 || Number(match[3]) > 59 || Number(match[4]) > 59
      || match[6] === "-00:00" || (match[6] !== "Z" && Number(match[6].slice(1, 3)) > 23)) return null;
  const millisecond = Date.parse(`${match[1]}T${match[2]}:${match[3]}:${match[4]}${match[6]}`);
  if (!Number.isFinite(millisecond)) return null;
  const utc = new Date(millisecond).toISOString();
  const msk = new Date(millisecond + 3 * 60 * 60 * 1000).toISOString();
  const date = msk.slice(0, 10);
  if (!isCalendarDate(date) || !isCalendarDate(utc.slice(0, 10))) return null;
  const micros = (match[5] || "").padEnd(6, "0");
  const fraction = micros.replace(/0+$/, "");
  const clock = msk.slice(11, 19);
  return { millisecond, micros, date, time: fraction ? `${clock}.${fraction}` : clock.endsWith(":00") ? clock.slice(0, 5) : clock };
}

function before(a: Instant, b: Instant): boolean {
  return a.millisecond < b.millisecond || (a.millisecond === b.millisecond && a.micros < b.micros);
}

function future(instant: Instant): boolean {
  return instant.millisecond + Number(instant.micros) / 1000 > Date.now();
}

function matchingUtc(echo: unknown, expected: Instant): boolean {
  if (typeof echo !== "string" || !echo.endsWith("Z")) return false;
  const actual = parseInstant(echo);
  return actual !== null && actual.millisecond === expected.millisecond && actual.micros === expected.micros;
}

function timeStamp(date: string, time: string): string | null {
  if (!isCalendarDate(date) || !/^\d{2}:\d{2}(?::\d{2}(?:\.\d{1,6})?)?$/.test(time)) return null;
  const timestamp = `${date}T${time.length === 5 ? time + ":00" : time}+03:00`;
  return parseInstant(timestamp) ? timestamp : null;
}

function parseGuestCount(value: string): number | null {
  return /^[1-9][0-9]{0,9}$/.test(value) && Number(value) <= 2_147_483_647 ? Number(value) : null;
}

function CompareInner() {
  const params = useSearchParams();
  const targetType = (params.get("type") || "artist").toLowerCase();
  const idsParam = params.get("ids") || "";
  const dates = params.getAll("date"), starts = params.getAll("starts_at"), ends = params.getAll("ends_at");
  const date = dates.length ? dates[0] : null;
  const invalidDate = dates.length > 1 || (date !== null && !isCalendarDate(date));
  const hasInterval = starts.length > 0 || ends.length > 0;
  const start = starts.length === 1 ? parseInstant(starts[0]) : null;
  const end = ends.length === 1 ? parseInstant(ends[0]) : null;
  const interval = hasInterval && !invalidDate && date && start && end && start.date === date && future(start) && before(start, end)
    ? { startsAt: starts[0], endsAt: ends[0], start, end } : null;
  const invalidInterval = hasInterval && !interval;
  const guestParams = params.getAll("guest_count");
  const hasGuests = guestParams.length > 0;
  const guestCount = targetType === "venue" && guestParams.length === 1 ? parseGuestCount(guestParams[0]) : null;
  const invalidGuests = hasGuests && guestCount === null;
  // Each exact selection has its own read state; stale responses cannot cross date/time scopes.
  return <CompareSelection key={JSON.stringify([targetType, idsParam, dates, starts, ends, guestParams])}
    targetType={targetType} idsParam={idsParam} date={date} invalidDate={invalidDate}
    interval={interval} invalidInterval={invalidInterval} hasInterval={hasInterval} guestCount={guestCount}
    guestRaw={guestCount !== null ? guestParams[0] : null} hasGuests={hasGuests} invalidGuests={invalidGuests} query={params.toString()} />;
}

function CompareSelection({ targetType, idsParam, date, invalidDate, interval, invalidInterval, hasInterval,
  guestCount, guestRaw, hasGuests, invalidGuests, query }: {
  targetType: string; idsParam: string; date: string | null; invalidDate: boolean;
  interval: Interval | null; invalidInterval: boolean; hasInterval: boolean;
  guestCount: number | null; guestRaw: string | null; hasGuests: boolean; invalidGuests: boolean; query: string;
}) {
  const router = useRouter();
  const ids = idsParam.split(",").map((s) => s.trim()).filter(Boolean);
  const validSelection = ids.length >= 2 && ids.length <= 4 && new Set(ids).size === ids.length && ["artist", "venue"].includes(targetType);
  const [dateInput, setDateInput] = useState(invalidDate ? "" : date || "");
  const [dateInputError, setDateInputError] = useState("");
  const [showTime, setShowTime] = useState(hasInterval);
  const [startInput, setStartInput] = useState(interval?.start.time || "");
  const [endInput, setEndInput] = useState(interval?.end.time || "");
  const [endDateInput, setEndDateInput] = useState(interval && interval.end.date !== date ? interval.end.date : "");
  const [showGuests, setShowGuests] = useState(hasGuests && targetType === "venue");
  const [guestInput, setGuestInput] = useState(guestRaw || "");
  const [guestError, setGuestError] = useState("");
  const invalidTimeSelection = invalidDate || invalidInterval;
  const invalidSelection = invalidTimeSelection || invalidGuests;
  const timeRequested = Boolean(startInput || endInput || endDateInput);
  const inputChanged = dateInput !== (date || "") || startInput !== (interval?.start.time || "") ||
    endInput !== (interval?.end.time || "") || endDateInput !== (interval && interval.end.date !== date ? interval.end.date : "");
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
    if (invalidSelection) {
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
    if (interval) {
      requested.set("starts_at", interval.startsAt);
      requested.set("ends_at", interval.endsAt);
    }
    if (guestRaw !== null) requested.set("guest_count", guestRaw);
    api<{ fields: string[]; detail_fields?: string[]; columns: CompareColumn[]; note?: string; availability_date?: string; availability_starts_at?: string; availability_ends_at?: string; guest_count?: number }>(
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
        const availabilityField = guestCount !== null ? "guest_fit" : interval ? "availability_on_interval" : "availability_on_date";
        const matchesDate = date !== null ? data.availability_date === date : data.availability_date === undefined;
        const matchesTime = interval ? matchingUtc(data.availability_starts_at, interval.start) && matchingUtc(data.availability_ends_at, interval.end)
          : data.availability_starts_at === undefined && data.availability_ends_at === undefined;
        // A guest context requires the same hall's combined result and exact
        // numeric/time echoes. Any-hall day/interval fields are not a fallback.
        const hasAvailability = Array.isArray(data.detail_fields) && data.detail_fields.includes(availabilityField)
          && (guestCount !== null ? data.guest_count === guestCount && matchesDate && matchesTime
            : date !== null && matchesDate && (!interval || matchesTime));
        setAvailabilityConfirmed(hasAvailability);
        setFields(comparisonFields(targetType, data.fields || [], data.detail_fields, hasAvailability ? availabilityField : null));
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
  }, [targetType, idsParam, date, invalidSelection, interval, guestCount, guestRaw, validSelection, retry]);

  const profileHref = (id: string) => `/${targetType === "venue" ? "venues" : "artists"}/${id}`;
  function changeDate(next: string | null, startsAt?: string, endsAt?: string) {
    const updated = new URLSearchParams(query);
    updated.delete("date");
    updated.delete("starts_at");
    updated.delete("ends_at");
    if (next !== null) updated.set("date", next);
    if (startsAt && endsAt) {
      updated.set("starts_at", startsAt);
      updated.set("ends_at", endsAt);
    }
    router.push(`/compare?${updated.toString()}`, { scroll: false });
  }

  function applySelection() {
    if (!isCalendarDate(dateInput)) { setDateInputError("Укажите корректную дату."); return; }
    if (!timeRequested) { changeDate(dateInput); return; }
    const startsAt = timeStamp(dateInput, startInput), endsAt = timeStamp(endDateInput || dateInput, endInput);
    const start = startsAt && parseInstant(startsAt), end = endsAt && parseInstant(endsAt);
    if (!start || !end || !startsAt || !endsAt) {
      setDateInputError("Укажите обе границы времени (ЧЧ:ММ, при необходимости секунды)."); return;
    }
    if (!future(start)) { setDateInputError("Начало должно быть в будущем."); return; }
    if (!before(start, end)) {
      setDateInputError("Окончание должно быть позже начала. Если мероприятие продолжается после полуночи, укажите дату окончания."); return;
    }
    changeDate(dateInput, startsAt, endsAt);
  }

  function clearTimes() {
    setStartInput(""); setEndInput(""); setEndDateInput(""); setDateInputError("");
    if (hasInterval) {
      // Remove only interval parameters; an independently malformed date must
      // not become a silently selected first date.
      const updated = new URLSearchParams(query);
      updated.delete("starts_at"); updated.delete("ends_at");
      router.push(`/compare?${updated.toString()}`, { scroll: false });
    }
  }

  function applyGuestCount() {
    if (targetType !== "venue" || parseGuestCount(guestInput) === null) {
      setGuestError("Укажите положительное целое число гостей от 1 до 2 147 483 647."); return;
    }
    const updated = new URLSearchParams(query);
    updated.delete("guest_count");
    updated.set("guest_count", guestInput);
    router.push(`/compare?${updated.toString()}`, { scroll: false });
  }

  function clearGuestCount() {
    setGuestInput(""); setGuestError(""); setShowGuests(false);
    if (!hasGuests) return;
    const updated = new URLSearchParams(query);
    updated.delete("guest_count");
    router.push(`/compare?${updated.toString()}`, { scroll: false });
  }

  return (
    <main className="compare-reference catalog-reference page-enter">
      <Link className="profile-back" href="/cabinet/customer/favorites">← К избранному</Link>
      <header className="compare-heading"><div><h1>Сравнение кандидатов</h1><p>Сравните профили и выберите тех, кто лучше всего подходит вашему событию.</p></div><p className="compare-heading-note">Разные таланты.<br />Одно большое событие.</p></header>
      {validSelection ? <div className={styles.dateForm}><form onSubmit={event => { event.preventDefault(); applySelection(); }}>
        <div className={styles.dateControls}>
          <label>Дата события (МСК)<input type="date" value={dateInput} onChange={event => { setDateInput(event.target.value); setDateInputError(""); }} /></label>
          {!timeRequested ? <button className="btn" type="submit" disabled={!dateInput || (!invalidTimeSelection && !inputChanged)}>Проверить дату</button> : null}
          {date !== null ? <button type="button" className="btn secondary" onClick={() => changeDate(null)}>Сбросить дату</button> : null}
        </div>
        <div className={styles.timeControls}>
          {!showTime ? <button className="btn secondary" type="button" onClick={() => setShowTime(true)}>Указать точное время</button> : <>
          <p className={styles.timeHeading}>Точное время (необязательно)</p>
          <div className={styles.dateControls}>
            <label>Начало (МСК)<input type="text" placeholder="ЧЧ:ММ" value={startInput} onChange={e => { setStartInput(e.target.value); setDateInputError(""); }} /></label>
            <label>Окончание (МСК)<input type="text" placeholder="ЧЧ:ММ" value={endInput} onChange={e => { setEndInput(e.target.value); setDateInputError(""); }} /></label>
            <label>Дата окончания (если другая)<input type="date" value={endDateInput} onChange={e => { setEndDateInput(e.target.value); setDateInputError(""); }} /></label>
            {timeRequested ? <button className="btn" type="submit" disabled={!dateInput || (!invalidTimeSelection && !inputChanged)}>Проверить время</button> : null}
            {hasInterval || timeRequested ? <button type="button" className="btn secondary" onClick={clearTimes}>Сбросить время</button> : <button type="button" className="btn secondary" onClick={() => setShowTime(false)}>Скрыть время</button>}
          </div>
          <p>Без времени сравнивается день. Если время окончания в другой день, выберите эту дату.</p>
          </>}
        </div>
        {date !== null && !invalidDate ? <p><strong>Выбранная дата сравнения: {date.split("-").reverse().join(".")} (МСК).</strong>{inputChanged ? ` Нажмите «${timeRequested ? "Проверить время" : "Проверить дату"}», чтобы обновить сравнение.` : ""}</p> : null}
        {interval ? <p><strong>Выбранное время: {interval.start.time} – {interval.end.date !== date ? interval.end.date.split("-").reverse().join(".") + " " : ""}{interval.end.time} (МСК).</strong></p> : null}
        <p>День по Москве. {interval ? "Одно опубликованное окно должно охватывать всё указанное время. " : ""}Опубликованное окно не гарантирует бронь; отсутствие данных не означает занятость.</p>
        {invalidDate || invalidInterval || dateInputError ? <p role="alert">{dateInputError || (invalidDate ? "Некорректная дата в ссылке. Укажите дату заново или сбросьте её." : "Некорректное время в ссылке. Укажите обе границы в будущем и дату заново или сбросьте время.")}</p> : null}
      </form>
      {targetType === "venue" || hasGuests ? <form className={styles.timeControls} onSubmit={event => { event.preventDefault(); applyGuestCount(); }}>
        {targetType === "venue" ? (!showGuests ? <button type="button" className="btn secondary" onClick={() => setShowGuests(true)}>Указать число гостей</button> : <>
          <p className={styles.timeHeading}>Число гостей (необязательно)</p>
          <div className={styles.dateControls}>
            <label>Количество гостей<input type="text" inputMode="numeric" placeholder="Не указано" value={guestInput}
              onChange={event => { setGuestInput(event.target.value); setGuestError(""); }} /></label>
            <button type="submit" className="btn" disabled={!guestInput || (!invalidGuests && guestInput === guestRaw)}>Проверить число гостей</button>
            <button type="button" className="btn secondary" onClick={clearGuestCount}>{hasGuests || guestInput ? "Сбросить число гостей" : "Скрыть число гостей"}</button>
          </div>
          {guestCount !== null ? <p><strong>Выбранное число гостей: {guestCount.toLocaleString("ru-RU")}.</strong>{guestInput !== guestRaw ? " Нажмите «Проверить число гостей», чтобы обновить сравнение." : ""}</p> : null}
          <p>Вместимость указана в карточке зала и не гарантирует фактическую рассадку или бронирование.{date ? " Проверяется одно окно в том же зале на выбранную дату или время." : ""}</p>
        </>) : <button type="button" className="btn secondary" onClick={clearGuestCount}>Сбросить число гостей</button>}
        {invalidGuests || guestError ? <p role="alert">{guestError || (targetType === "venue" ? "Число гостей в ссылке некорректно. Укажите число заново или сбросьте его." : "Число гостей можно указать только для сравнения площадок. Сбросьте его.")}</p> : null}
      </form> : null}
      </div> : null}
      {!invalidSelection && !ready ? <div className="saved-collection-grid" role="status" aria-label="Загрузка сравнения"><div className="skeleton" /><div className="skeleton" /><div className="skeleton" /></div> : null}
      {!invalidSelection && ready && !error && (date !== null || guestCount !== null) && !availabilityConfirmed && columns.length ? <p className={styles.dateNotice} role="status">{guestCount !== null ? "Не удалось подтвердить соответствие числу гостей" : `Не удалось подтвердить доступность на выбранн${interval ? "ое время" : "ую дату"}`}. Остальные данные сравнения доступны ниже.</p> : null}
      {ready && error ? <article className="card saved-empty-state"><span className="saved-empty-icon" aria-hidden="true">⇄</span><h2>{readError ? "Не удалось загрузить сравнение" : "Кого сравним?"}</h2><p role="alert">{error}</p><div className="saved-empty-actions">{readError ? <button type="button" className="btn" onClick={() => setRetry((value) => value + 1)}>Повторить загрузку сравнения</button> : <><Link className="btn" href="/cabinet/customer/favorites">Выбрать из избранного</Link><Link className="btn secondary" href="/search">Открыть каталог</Link></>}</div></article> : null}
      {!invalidSelection && ready && !error && columns.length > 0 ? <div className="compare-layout">
        <aside className="compare-categories"><p>Подобрать ещё</p><nav aria-label="Найти кандидатов по категории">{Object.entries(CATEGORY).map(([code, label]) => <Link key={code} href={`/search?${new URLSearchParams({ category: code, kind: code === "venue" ? "venue" : "artist" }).toString()}`} className={columns.some((column) => column.category === code) ? "is-active" : undefined}><span aria-hidden="true">{code === "venue" ? "⌂" : code === "dj" ? "♫" : code === "photo" ? "◎" : "◇"}</span>{label}</Link>)}</nav></aside>
        <div className="compare-results">
          <p className="compare-scroll-hint" id="compare-scroll-hint">Прокрутите таблицу по горизонтали, чтобы увидеть всех кандидатов.</p>
          <div className="compare-table-scroll" aria-describedby="compare-scroll-hint" tabIndex={0} role="region" aria-label="Таблица сравнения кандидатов"><table className="compare-table" style={{ minWidth: `var(--compare-min-width, ${135 + columns.length * 210}px)` }}><caption className="catalog-sr-only">Публичные сведения о выбранных кандидатах</caption><thead><tr><th scope="col" className="compare-row-label">{columns.length} кандидата</th>{columns.map((column) => <th scope="col" key={column.id}><div className="compare-profile-heading"><div className="compare-profile-media"><Link href={profileHref(column.id)} aria-label={`Открыть профиль: ${column.name}`}><ProfileMedia src={column.media_url} name={column.name} compact /></Link><FavoriteToggle compact className="catalog-card-favorite" targetType={targetType === "venue" ? "venue" : "artist"} targetId={column.id} /></div><Link className="compare-profile-name" href={profileHref(column.id)}>{column.name}</Link><span className="compare-profile-category">{categoryLabel(column.category)}</span></div></th>)}</tr></thead><tbody>{fields.map((field) => <tr key={field}><th scope="row">{fieldLabels[field]}</th>{columns.map((column) => {
          const raw = comparisonValue(column, field, guestCount, date !== null);
          const unknown = raw === null || raw === undefined || raw === "" || raw === "неизвестно";
          const placeholder = (field === "availability_on_date" || field === "availability_on_interval" || field === "guest_fit") ? "Нет подтверждённых данных" : ["formats", "travel_ok", "district", "metro"].includes(field) ? "Не указано" : "Нет данных";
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
