"use client";

import { FormEvent, useEffect, useMemo, useRef, useState } from "react";
import { api, ApiError, isWriteRole, trackClientEvent } from "@/lib/api";
import { DashboardWidget } from "../../DashboardWidget";

type CalendarTarget = { resource_type: string; resource_id: string; label: string };

type OpenSlotsWidgetProps = {
  orgId: string;
  role: string;
  orgName?: string;
  supplyKind?: "artist" | "venue";
  onChanged?: () => void;
};

function eveningIso(day: string, hour: number, minute = 0): string {
  const hh = String(hour).padStart(2, "0");
  const mm = String(minute).padStart(2, "0");
  return `${day}T${hh}:${mm}:00+03:00`;
}

function addDaysIso(from: Date, days: number): string {
  const d = new Date(from);
  d.setDate(d.getDate() + days);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

export function OpenSlotsWidget({ orgId, role, orgName, supplyKind = "artist", onChanged }: OpenSlotsWidgetProps) {
  const [targetState, setTargetState] = useState<{
    orgId: string; status: "loading" | "ready" | "error"; targets: CalendarTarget[];
  }>({ orgId: "", status: "loading", targets: [] });
  const targetLoadId = useRef(0);
  const [targetId, setTargetId] = useState("");
  const [days, setDays] = useState(14);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState("");
  const [constellationDays, setConstellationDays] = useState(0);

  const targetStatus = targetState.orgId === orgId ? targetState.status : "loading";
  const slotTargets = useMemo(
    () => targetStatus === "ready"
      ? targetState.targets.filter((t) => t.resource_type === "artist" || t.resource_type === "hall")
      : [],
    [targetState.targets, targetStatus],
  );
  const target = slotTargets.find((t) => t.resource_id === targetId) || slotTargets[0] || null;
  const canManage = isWriteRole(role);

  async function reloadTargets() {
    const id = ++targetLoadId.current;
    setTargetState({ orgId, status: "loading", targets: [] });
    try {
      const res = await api<{ items: CalendarTarget[] }>(
        `/organizations/${encodeURIComponent(orgId)}/calendar-targets`,
      );
      if (id !== targetLoadId.current) return false;
      setTargetState({ orgId, status: "ready", targets: res.items });
      const firstSlot = res.items.find((t) => t.resource_type === "artist" || t.resource_type === "hall");
      setTargetId(firstSlot?.resource_id || "");
      return true;
    } catch {
      if (id === targetLoadId.current) setTargetState({ orgId, status: "error", targets: [] });
      return false;
    }
  }

  useEffect(() => {
    if (!orgId) return;
    void reloadTargets();
  }, [orgId]);

  async function ensureCatalogProfile() {
    setBusy(true);
    setError("");
    try {
      if (supplyKind === "venue") {
        await api("/venues", {
          method: "POST",
          body: JSON.stringify({
            organization_id: orgId,
            name: (orgName || "Площадка").trim() || "Площадка",
            city: "Москва",
            capacity: 100,
          }),
        });
      } else {
        await api("/artists", {
          method: "POST",
          body: JSON.stringify({
            organization_id: orgId,
            name: (orgName || "Исполнитель").trim() || "Исполнитель",
            city: "Москва",
            category: "dj",
          }),
        });
      }
      const loaded = await reloadTargets();
      onChanged?.();
      setResult(loaded
        ? "Профиль в каталоге создан — можно открывать свободные слоты."
        : "Профиль в каталоге создан, но календари пока не загружены.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Не удалось создать профиль");
    } finally {
      setBusy(false);
    }
  }

  async function openSlots(e: FormEvent) {
    e.preventDefault();
    if (!canManage || !target) {
      setError("Сначала создайте профиль в каталоге.");
      return;
    }
    setBusy(true);
    setError("");
    setResult("");
    setConstellationDays(0);
    const today = new Date();
    let created = 0;
    let conflicts = 0;
    let failed = 0;
    try {
      for (let i = 1; i <= days; i++) {
        const day = addDaysIso(today, i);
        try {
          await api("/slots", {
            method: "POST",
            body: JSON.stringify({
              resource_type: target.resource_type,
              resource_id: target.resource_id,
              starts_at: eveningIso(day, 18),
              ends_at: eveningIso(day, 22),
            }),
          });
          created += 1;
        } catch (err) {
          // POST /slots uses 409 for overlapping slots. Other failures do not
          // confirm whether a date was opened; never automatically retry it.
          if (err instanceof ApiError && err.status === 409) conflicts += 1;
          else failed += 1;
        }
      }
      trackClientEvent("cabinet.slots_opened", { created, skipped: conflicts, failed, days });
      if (created > 0) setConstellationDays(created);
      if (created > 0) onChanged?.();
      setResult(!created && conflicts && !failed
        ? "На этот период слоты уже есть."
        : `Открыто свободных вечеров: ${created}${conflicts ? ` · пересечение слотов: ${conflicts}` : ""}${failed ? ` · не подтверждено: ${failed}` : ""}.`);
      if (failed) setError("Не удалось подтвердить открытие всех дат. Проверьте календарь перед повторной попыткой.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Не удалось открыть слоты");
    } finally {
      setBusy(false);
    }
  }

  if (!orgId) return null;

  return (
    <DashboardWidget
      title="Свободные слоты"
      hint={
        supplyKind === "venue"
          ? "Залы без открытых дат не попадают в поиск заказчика."
          : "Без открытых дат вас нет в поиске. Заказчик бронирует ваш вечер."
      }
      accent={supplyKind === "venue" ? "venue" : "performer"}
      span="full"
      isEmpty={!canManage && slotTargets.length === 0}
      empty="Календарь настраивает владелец или менеджер."
    >
      {!canManage ? (
        <p className="timeline">Только просмотр: слоты открывает менеджер.</p>
      ) : targetStatus === "loading" ? (
        <p className="timeline" role="status">Загружаем календари…</p>
      ) : targetStatus === "error" ? (
        <div className="cabinet-inline-form">
          <p role="alert" style={{ color: "var(--danger)" }}>Не удалось загрузить календари. Попробуйте ещё раз.</p>
          {result ? <p className="timeline">{result}</p> : null}
          <button type="button" disabled={busy} onClick={() => void reloadTargets()}>Повторить загрузку</button>
        </div>
      ) : slotTargets.length === 0 ? (
        <div className="cabinet-inline-form">
          <p className="timeline">
            Чтобы открыть даты, нужен профиль в каталоге. Один шаг — и можно публиковать свободные вечера.
          </p>
          {error ? <p role="alert" style={{ color: "var(--danger)" }}>{error}</p> : null}
          {result ? <p className="timeline">{result}</p> : null}
          <button type="button" disabled={busy} onClick={() => void ensureCatalogProfile()}>
            {busy ? "Создаём…" : supplyKind === "venue" ? "Создать площадку в каталоге" : "Создать профиль в каталоге"}
          </button>
        </div>
      ) : (
        <form className="cabinet-inline-form" onSubmit={(e) => void openSlots(e)}>
          {slotTargets.length > 1 ? (
            <label>
              Календарь
              <select value={target?.resource_id || ""} onChange={(e) => setTargetId(e.target.value)}>
                {slotTargets.map((t) => (
                  <option key={t.resource_id} value={t.resource_id}>
                    {t.label}
                  </option>
                ))}
              </select>
            </label>
          ) : (
            <p className="timeline">Календарь: {target?.label}</p>
          )}
          <label>
            Ближайшие вечера 18:00–22:00 МСК
            <select value={days} onChange={(e) => setDays(Number(e.target.value))}>
              <option value={7}>7 дней</option>
              <option value={14}>14 дней</option>
              <option value={30}>30 дней</option>
            </select>
          </label>
          {error ? <p role="alert" style={{ color: "var(--danger)" }}>{error}</p> : null}
          {result ? (
            <div className="slot-success">
              <p className="timeline">{result}</p>
              {constellationDays > 0 ? (
                <div className="slot-constellation" aria-hidden="true">
                  {Array.from({ length: Math.min(constellationDays, 30) }, (_, i) => (
                    <span
                      key={i}
                      className="slot-constellation-dot"
                      style={{ animationDelay: `${i * 45}ms` }}
                    />
                  ))}
                </div>
              ) : null}
            </div>
          ) : null}
          <button type="submit" disabled={busy}>
            {busy ? "Открываем…" : "Открыть свободные слоты"}
          </button>
        </form>
      )}
    </DashboardWidget>
  );
}
