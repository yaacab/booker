"use client";

import { useEffect, useRef } from "react";
import { formatClock, formatDay, moscowDate } from "@/lib/format";

export type SlotRow = {
  id: string;
  starts_at: string;
  ends_at?: string;
  status: string;
  hall?: string;
  buffer_before_min?: number;
  buffer_after_min?: number;
  busy_source?: string;
};

function bufferCopy(slot: SlotRow): string | null {
  const parts: string[] = [];
  if (slot?.buffer_before_min) parts.push(`буфер ${slot.buffer_before_min} мин до`);
  if (slot?.buffer_after_min) parts.push(`буфер ${slot.buffer_after_min} мин после`);
  return parts.length ? parts.join(" · ") : null;
}

function statusCopy(status: string, busySource?: string, approximate = false): { label: string; cls: string } {
  if (status === "open") return approximate
    ? { label: "уточнить доступность", cls: "wait" }
    : { label: "свободен", cls: "ok" };
  if (status === "held") return { label: "hold", cls: "wait" };
  if (status === "confirmed") return { label: "занят", cls: "live" };
  if (status === "busy") {
    if (busySource === "vacation") return { label: "отпуск", cls: "wait" };
    if (busySource === "ical") return { label: "занят (iCal)", cls: "live" };
    return { label: "занят", cls: "live" };
  }
  return { label: status, cls: "live" };
}

function groups(slots: SlotRow[]): { day: string; items: SlotRow[] }[] {
  const now = Date.now();
  const ordered = [...slots]
    .filter((s) => {
      if (!s.ends_at) return true;
      if (s.status === "open" && new Date(s.ends_at).getTime() < now) return false;
      return new Date(s.ends_at).getTime() >= now - 60 * 60 * 1000;
    })
    .sort((a, b) => a.starts_at.localeCompare(b.starts_at));
  const map = new Map<string, SlotRow[]>();
  for (const s of ordered) {
    const day = formatDay(s.starts_at);
    const list = map.get(day) || [];
    list.push(s);
    map.set(day, list);
  }
  return [...map.entries()].map(([day, items]) => ({ day, items }));
}

export function SlotList({
  slots,
  value,
  onChange,
  selectable = false,
  approximate = false,
  highlightDay,
}: {
  slots: SlotRow[];
  value?: string;
  onChange?: (id: string) => void;
  selectable?: boolean;
  approximate?: boolean;
  highlightDay?: string | null;
}) {
  const hitRef = useRef<{ el: HTMLElement; day: string } | null>(null);

  useEffect(() => {
    const hit = hitRef.current;
    if (!hit) return;
    // highlightDay больше не совпадает с подсвеченной секцией — сбрасываем ссылку.
    if (!highlightDay || hit.day !== highlightDay) {
      hitRef.current = null;
      return;
    }
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    hit.el.scrollIntoView({ block: "nearest", behavior: reduce ? "auto" : "smooth" });
  }, [highlightDay, slots]);
  if (!slots.length) {
    return (
      <p className="timeline">
        В календаре пока нет доступных слотов. Выберите другую дату или отправьте запрос участнику.
      </p>
    );
  }

  const days = groups(slots);
  if (!days.length) {
    return (
      <p className="timeline">
        Доступных будущих слотов нет. Выберите другую дату или обратитесь к оператору.
      </p>
    );
  }

  return (
    <div className="slot-groups">
      {days.map((g) => {
        const day = highlightDay ?? "";
        const hit = Boolean(day && g.items.some((s) => moscowDate(s.starts_at) === day));
        return (
        <section
          key={g.day}
          ref={
            hit
              ? (el) => {
                  hitRef.current = el ? { el, day } : null;
                }
              : undefined
          }
          className={hit ? "slot-day-hit" : undefined}
        >
          <h3 className="slot-day">{g.day}{hit ? " · эта дата" : ""}</h3>
          <ul className="slot-list">
            {g.items.map((s) => {
              const st = statusCopy(s.status, s.busy_source, approximate);
              const open = s.status === "open";
              const on = value === s.id;
              const buffer = bufferCopy(s);
              const inner = (
                <>
                  <span className="slot-when">
                    {s.hall ? `${s.hall} · ` : ""}
                    {formatClock(s.starts_at)}
                    <span className="timeline"> МСК</span>
                    {buffer ? <span className="timeline"> · {buffer}</span> : null}
                  </span>
                  <span className={`chip ${st.cls}`}>{st.label}</span>
                </>
              );
              return (
                <li key={s.id}>
                  {selectable && open ? (
                    <button
                      type="button"
                      className={`slot-btn${on ? " on" : ""}`}
                      onClick={() => onChange?.(s.id)}
                      aria-pressed={on}
                    >
                      {inner}
                    </button>
                  ) : (
                    <div className={`slot-btn${open ? "" : " locked"}`}>{inner}</div>
                  )}
                </li>
              );
            })}
          </ul>
        </section>
        );
      })}
    </div>
  );
}
