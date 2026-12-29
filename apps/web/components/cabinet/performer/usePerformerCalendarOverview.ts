"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api } from "@/lib/api";
import { parseBookerDate } from "@/lib/format";
import type { PerformerBooking, PerformerVacationItem } from "./types";

type CalendarSlot = { id: string; status: string; starts_at: string; ends_at: string };

export function usePerformerCalendarOverview(orgId: string, artistId: string, bookings: PerformerBooking[]) {
  const [slots, setSlots] = useState<CalendarSlot[]>([]);
  const [vacation, setVacation] = useState<PerformerVacationItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const key = `${orgId}:${artistId}`;
  const [loadedKey, setLoadedKey] = useState("");
  const generation = useRef(0);

  const reload = useCallback(async () => {
    if (!orgId) return;
    const request = ++generation.current;
    setLoading(true);
    try {
      const [calendarResult, vacationResult] = await Promise.allSettled([
        artistId ? api<{ slots: CalendarSlot[] }>(`/artists/${encodeURIComponent(artistId)}`) : Promise.resolve({ slots: [] }),
        api<{ items: PerformerVacationItem[] }>(`/organizations/${encodeURIComponent(orgId)}/vacation`),
      ]);
      if (request !== generation.current) return;
      setVacation(vacationResult.status === "fulfilled" ? vacationResult.value.items : []);
      if (calendarResult.status === "rejected") throw calendarResult.reason;
      setSlots(calendarResult.value.slots || []);
      setError("");
    } catch {
      if (request !== generation.current) return;
      setError("Не удалось загрузить календарь. Повторите загрузку.");
      setVacation([]);
      setSlots([]);
    } finally {
      if (request === generation.current) {
        setLoadedKey(key);
        setLoading(false);
      }
    }
  }, [orgId, artistId, key]);

  useEffect(() => {
    void reload();
    return () => { generation.current++; };
  }, [reload]);

  const now = Date.now();

  const openSlots = useMemo(
    () =>
      slots
        .filter((s) => s.status === "open" && parseBookerDate(s.starts_at).getTime() >= now)
        .sort((a, b) => parseBookerDate(a.starts_at).getTime() - parseBookerDate(b.starts_at).getTime()),
    [slots, now],
  );

  const busySlots = useMemo(
    () =>
      slots
        .filter((s) => !["open", "cancelled"].includes(s.status) && parseBookerDate(s.starts_at).getTime() >= now - 86_400_000)
        .sort((a, b) => parseBookerDate(a.starts_at).getTime() - parseBookerDate(b.starts_at).getTime())
        .slice(0, 6),
    [slots, now],
  );

  const activeVacation = useMemo(() => vacation.find((v) => v.active), [vacation]);

  const confirmedDates = useMemo(
    () =>
      bookings.filter(
        (b) =>
          b.event_date &&
          (b.status === "Confirmed" || b.status === "InProgress") &&
          parseBookerDate(b.event_date).getTime() >= now - 86_400_000,
      ).length,
    [bookings, now],
  );

  return {
    slots,
    openSlots,
    busySlots,
    activeVacation,
    confirmedDates,
    loading: loading || loadedKey !== key,
    error: loadedKey === key ? error : "",
    reload,
  };
}
