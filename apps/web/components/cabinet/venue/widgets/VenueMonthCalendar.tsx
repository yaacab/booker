"use client";

import { useEffect, useState } from "react";
import { api, getActiveOrg, getToken } from "@/lib/api";
import { CALENDAR_STATUS_LABELS, entriesOnDay, moscowDay, type CalendarEntry } from "@/lib/calendarMonth";
import { formatClock } from "@/lib/format";
import { MonthCalendar } from "../../MonthCalendar";
import { CabinetIcon } from "../../CabinetIcon";

type HallSlot = CalendarEntry & { hall: string; hall_id?: string };
type VenueHall = { id: string; name: string };
type CalendarRead = {
  venueId: string; revision: number; halls: VenueHall[]; slots: HallSlot[]; error: string;
  token: string | null; orgId: string | null;
};

export function VenueMonthCalendar({ venueId }: { venueId: string; hallNames?: string[] }) {
  const [read, setRead] = useState<CalendarRead | null>(null);
  const [revision, setRevision] = useState(0);
  const [selectedHall, setHall] = useState<{ id?: string; name: string } | null>(null);
  const [view, setView] = useState<"week" | "month">("week");
  const [showHolds, setShowHolds] = useState(true);
  const [anchor, setAnchor] = useState(() => moscowDay(new Date().toISOString()));
  useEffect(() => { setHall(null); }, [venueId]);
  useEffect(() => {
    let active = true;
    const scope = { venueId, revision, token: getToken(), orgId: getActiveOrg() };
    const isCurrent = () => active && getToken() === scope.token && getActiveOrg() === scope.orgId;
    api<{ halls: VenueHall[]; slots: HallSlot[] }>(`/venues/${encodeURIComponent(venueId)}`).then(data => {
      if (!Array.isArray(data.halls) || !Array.isArray(data.slots)) throw new Error("Incomplete venue calendar");
      if (isCurrent()) setRead({ ...scope, halls: data.halls, slots: data.slots, error: "" });
    }).catch(() => {
      if (isCurrent()) setRead({ ...scope, halls: [], slots: [], error: "Не удалось загрузить календарь залов." });
    });
    return () => { active = false; };
  }, [venueId, revision]);
  const current = read?.venueId === venueId && read.revision === revision ? read : null;
  const loading = !current;
  const error = current?.error || "";
  const slots = current?.slots || [];
  const venueHalls = current?.halls || [];
  const hallById = new Map(venueHalls.map(item => [item.id, item]));
  // Do not infer individual identity from names if any slot lacks a matching ID.
  const hasHallIds = slots.every(slot => slot.hall_id && hallById.get(slot.hall_id)?.name === slot.hall);
  const hallCounts = new Map<string, number>();
  for (const item of venueHalls) hallCounts.set(item.name, (hallCounts.get(item.name) || 0) + 1);
  const sortedHalls = [...venueHalls].sort((a, b) => a.name.localeCompare(b.name, "ru") || a.id.localeCompare(b.id));
  const rows: { key: string; name: string; label: string; id?: string }[] = hasHallIds
    ? sortedHalls.map(item => ({
        key: item.id, id: item.id, name: item.name,
        label: (hallCounts.get(item.name) || 0) > 1
          ? `${item.name} №${sortedHalls.filter(hall => hall.name === item.name).findIndex(hall => hall.id === item.id) + 1}`
          : item.name,
      }))
    : [...hallCounts.keys()].sort((a, b) => a.localeCompare(b, "ru")).map(name => ({
        key: name, name,
        label: (hallCounts.get(name) || 0) > 1 ? `${name} (сводка, залов: ${hallCounts.get(name)})` : name,
      }));
  const hall = selectedHall && (hasHallIds
    ? rows.find(row => row.id === selectedHall.id) ||
      (!selectedHall.id && hallCounts.get(selectedHall.name) === 1 ? rows.find(row => row.name === selectedHall.name) : undefined)
    : rows.find(row => row.name === selectedHall.name));
  const slotKey = (slot: HallSlot) => hasHallIds ? slot.hall_id : slot.hall;
  const rowByKey = new Map(rows.map(row => [row.key, row]));
  function refresh() {
    if (current && getToken() === current.token && getActiveOrg() === current.orgId) setRevision(value => value + 1);
  }
  const visibleSlots = slots.filter(slot => (!hall || slotKey(slot) === hall.key) && (showHolds || !["held", "hold"].includes(slot.status))).map(slot => ({ ...slot, label: rowByKey.get(slotKey(slot) || "")?.label || slot.hall }));
  const anchorDate = new Date(`${anchor}T12:00:00Z`);
  const mondayOffset = (anchorDate.getUTCDay() + 6) % 7;
  const days = Array.from({ length: 7 }, (_, index) => new Date(Date.UTC(anchorDate.getUTCFullYear(), anchorDate.getUTCMonth(), anchorDate.getUTCDate() - mondayOffset + index, 12)).toISOString().slice(0, 10));
  function moveWeek(offset: number) { setAnchor(new Date(Date.UTC(anchorDate.getUTCFullYear(), anchorDate.getUTCMonth(), anchorDate.getUTCDate() + offset * 7, 12)).toISOString().slice(0, 10)); }

  return <section className="venue-calendar-panel" aria-label="Календарь залов">
    {loading ? <p role="status" className="workspace-soft-empty">Загружаем календарь…</p> : error ? <div>
      <p role="alert">{error}</p>
      <button type="button" className="secondary" onClick={refresh}>Повторить загрузку</button>
    </div> : null}
    <div hidden={loading || Boolean(error)} key={venueId}>
      {!hasHallIds && [...hallCounts.values()].some(count => count > 1) && <p role="status">Для одноимённых залов показана общая сводка интервалов. Доступность конкретного зала неизвестна.</p>}
      <div className="venue-calendar-toolbar">
        {view === "week" ? <div className="month-navigation"><button type="button" className="secondary month-arrow" aria-label="Предыдущая неделя" onClick={() => moveWeek(-1)}>‹</button><strong aria-live="polite">{new Date(`${days[0]}T12:00:00Z`).toLocaleDateString("ru-RU", { day: "numeric", month: "short", timeZone: "UTC" })} — {new Date(`${days[6]}T12:00:00Z`).toLocaleDateString("ru-RU", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" })}</strong><button type="button" className="secondary month-arrow" aria-label="Следующая неделя" onClick={() => moveWeek(1)}>›</button><button type="button" className="secondary" onClick={() => setAnchor(moscowDay(new Date().toISOString()))}>Сегодня</button></div> : <strong>Занятость залов</strong>}
        <button type="button" className="secondary" onClick={refresh}>Обновить календарь</button>
        <div className="calendar-view-switch" role="group" aria-label="Вид календаря залов"><button type="button" aria-pressed={view === "week"} onClick={() => setView("week")}>Неделя</button><button type="button" aria-pressed={view === "month"} onClick={() => setView("month")}>Месяц</button></div>
      </div>
      {view === "month" ? <MonthCalendar entries={visibleSlots} label="Календарь залов по месяцам" manageHref="#calendar-manage" /> : <div className="venue-week-scroll"><table className="venue-week-table"><caption className="sr-only">Опубликованные слоты по залам. Время московское.</caption><thead><tr><th scope="col">Залы</th>{days.map(day => <th scope="col" key={day}><strong>{new Date(`${day}T12:00:00Z`).toLocaleDateString("ru-RU", { weekday: "short", timeZone: "UTC" })}</strong><span>{new Date(`${day}T12:00:00Z`).toLocaleDateString("ru-RU", { day: "numeric", month: "short", timeZone: "UTC" })}</span></th>)}</tr></thead><tbody>
        {(hall ? [hall] : rows).map(row => <tr key={row.key}><th scope="row"><span className="venue-hall-icon"><CabinetIcon name="building" /></span><strong>{row.label}</strong></th>{days.map(day => <td key={day}>{entriesOnDay(visibleSlots.filter(slot => slotKey(slot) === row.key), day).map(slot => <div key={slot.id} className={`venue-week-slot status-${slot.status}`}><strong>{CALENDAR_STATUS_LABELS[slot.status] || slot.status}</strong><span>{formatClock(slot.starts_at)} — {formatClock(slot.ends_at)}</span></div>)}</td>)}</tr>)}
        {!rows.length ? <tr><td colSpan={8} className="workspace-soft-empty">Добавьте первый зал, чтобы планировать его доступность.</td></tr> : null}
      </tbody></table></div>}
      <footer className="venue-calendar-footer"><div className="month-legend"><span><i className="status-open" />Свободно</span><span><i className="status-booked" />Бронь</span><span><i className="status-held" />Удержание</span><span><i className="status-busy" />Занято</span></div><label className="calendar-holds-toggle"><input type="checkbox" checked={showHolds} onChange={event => setShowHolds(event.target.checked)} />Показывать удержания</label><label className="venue-hall-filter"><span className="sr-only">Фильтр по залам</span><select value={hall?.key || ""} onChange={event => setHall(rowByKey.get(event.target.value) || null)}><option value="">Все залы</option>{rows.map(row => <option key={row.key} value={row.key}>{row.label}</option>)}</select></label></footer>
      <p className="month-timezone">Пустая ячейка — нет опубликованных слотов. Время по Москве.</p>
    </div>
  </section>;
}
