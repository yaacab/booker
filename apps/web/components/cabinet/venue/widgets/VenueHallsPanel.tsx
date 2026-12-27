"use client";

import Link from "next/link";
import { FormEvent, useCallback, useEffect, useRef, useState } from "react";
import { api, isWriteRole, trackClientEvent } from "@/lib/api";
import { money } from "@/lib/format";
import { DashboardWidget } from "../../DashboardWidget";
import type { VenueHall } from "../types";

type Props = {
  venueId: string;
  venueName?: string;
  role: string;
};

export function VenueHallsPanel(props: Props) {
  // A new venue must never inherit the previous venue's lists or edit drafts.
  return <VenueHallsPanelForVenue key={props.venueId} {...props} />;
}

function VenueHallsPanelForVenue({ venueId, venueName, role }: Props) {
  const [halls, setHalls] = useState<VenueHall[]>([]);
  const [loading, setLoading] = useState(true);
  const [hallsError, setHallsError] = useState(false);
  const [name, setName] = useState("");
  const [capacity, setCapacity] = useState("100");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const canManage = isWriteRole(role);
  const [editing, setEditing] = useState<string | null>(null);
  const [tariffs, setTariffs] = useState<{ id: string; title: string; honorarium_rub: number }[]>([]);
  const [tariffsLoading, setTariffsLoading] = useState(true);
  const [tariffsError, setTariffsError] = useState(false);
  const [tariffEditing, setTariffEditing] = useState<string | null>(null);
  const [hallsRefreshWarning, setHallsRefreshWarning] = useState(false);
  const [tariffsRefreshWarning, setTariffsRefreshWarning] = useState(false);
  const hallRead = useRef(0);
  const tariffRead = useRef(0);
  const mounted = useRef(false);
  const mutationInFlight = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const loadTariffs = useCallback(async () => {
    if (!venueId) return false;
    const version = ++tariffRead.current;
    setTariffsLoading(true);
    setTariffsError(false);
    try {
      const v = await api<{ tariffs?: { id: string; title: string; honorarium_rub: number }[] }>(`/venues/${encodeURIComponent(venueId)}`);
      if (version !== tariffRead.current) return false;
      setTariffs(v.tariffs || []);
      setTariffsRefreshWarning(false);
      return true;
    } catch {
      if (version === tariffRead.current) {
        setTariffs([]);
        setTariffEditing(null);
        setTariffsError(true);
      }
      return false;
    } finally {
      if (version === tariffRead.current) setTariffsLoading(false);
    }
  }, [venueId]);
  useEffect(() => {
    void loadTariffs();
    return () => { tariffRead.current++; };
  }, [loadTariffs]);

  async function run(action: () => Promise<unknown>, after: () => Promise<boolean>, resource: "halls" | "tariffs") {
    if (!mounted.current || !canManage || !venueId || mutationInFlight.current || busy || (resource === "halls" ? loading || hallsError : tariffsLoading || tariffsError)) return { saved: false, refreshed: false };
    mutationInFlight.current = true;
    setBusy(true);
    setError("");
    try {
      try {
        await action();
      } catch (err) {
        setError(err instanceof Error ? err.message : "Не удалось сохранить");
        return { saved: false, refreshed: false };
      }
      // The write was acknowledged. A failed refresh must never invite a duplicate write.
      if (!mounted.current) return { saved: true, refreshed: false };
      const refreshed = await after();
      if (!refreshed) {
        if (resource === "halls") setHallsRefreshWarning(true);
        else setTariffsRefreshWarning(true);
      }
      return { saved: true, refreshed };
    } finally {
      mutationInFlight.current = false;
      if (mounted.current) setBusy(false);
    }
  }
  const base = `/venues/${encodeURIComponent(venueId)}`;

  const loadHalls = useCallback(async () => {
    if (!venueId) return false;
    const version = ++hallRead.current;
    setLoading(true);
    setHallsError(false);
    try {
      const res = await api<{ items: VenueHall[] }>(`/venues/${encodeURIComponent(venueId)}/halls`);
      if (version !== hallRead.current) return false;
      setHalls(res.items || []);
      setHallsRefreshWarning(false);
      return true;
    } catch {
      if (version === hallRead.current) {
        setHalls([]);
        setEditing(null);
        setHallsError(true);
      }
      return false;
    } finally {
      if (version === hallRead.current) setLoading(false);
    }
  }, [venueId]);

  useEffect(() => {
    void loadHalls();
    return () => { hallRead.current++; };
  }, [loadHalls]);

  async function addHall(e: FormEvent) {
    e.preventDefault();
    if (!canManage || !venueId || busy || loading || hallsError) return;
    const title = name.trim();
    if (!title) {
      setError("Укажите название зала");
      return;
    }
    const result = await run(async () => {
      await api(`${base}/halls`, {
        method: "POST",
        body: JSON.stringify({ name: title, capacity: Number(capacity) || 100 }),
      });
      trackClientEvent("cabinet.hall_created", { venue_id: venueId });
    }, loadHalls, "halls");
    if (result.saved) setName("");
  }

  if (!venueId) {
    return (
      <DashboardWidget
        title="Залы площадки"
        hint="Управление через /venues/{id}/halls"
        accent="venue"
        span="full"
        isEmpty
        empty="Сначала создайте площадку в блоке «Свободные слоты» на календаре."
      />
    );
  }

  return (
    <DashboardWidget
      title="Залы площадки"
      hint={
        venueName
          ? `${venueName} — каждый зал со своим календарём`
          : "Каждый зал — отдельный ресурс календаря"
      }
      accent="venue"
      span="full"
    >
      {loading ? <p className="timeline">Загружаем залы…</p> : null}
      {!loading && hallsError ? (
        <div>
          <p role="alert">Не удалось загрузить залы</p>
          {hallsRefreshWarning ? <p role="status">Изменения залов сохранены, но список не обновился.</p> : null}
          <button type="button" className="secondary" disabled={busy} onClick={() => void loadHalls()}>Повторить загрузку залов</button>
        </div>
      ) : null}
      {!loading && !hallsError && halls.length > 0 ? (
        <ul className="dashboard-list">
          {halls.map((h) => (
            <li key={h.id}>
              <article className="dashboard-action-card hall-card">
                {canManage && editing === h.id ? (
                  <form className="cabinet-inline-form" onSubmit={async (e) => { e.preventDefault(); const d = new FormData(e.currentTarget); if ((await run(() => api(`${base}/halls/${encodeURIComponent(h.id)}`, { method: "PATCH", body: JSON.stringify({ name: String(d.get("name") || "").trim(), capacity: Number(d.get("capacity") || 0) }) }), loadHalls, "halls")).saved) setEditing(null); }}>
                    <label>Название<input name="name" defaultValue={h.name} disabled={busy} required /></label>
                    <label>Вместимость<input name="capacity" type="number" min={1} defaultValue={h.capacity} disabled={busy} required /></label>
                    <button type="submit" disabled={busy}>Сохранить</button>
                    <button type="button" className="secondary" onClick={() => setEditing(null)}>Отмена</button>
                  </form>
                ) : (
                  <div>
                    <strong>{h.name}</strong>
                    <p className="timeline">Вместимость: {h.capacity} гостей</p>
                    {canManage ? <p><button type="button" className="linkish" disabled={busy} onClick={() => setEditing(h.id)}>Изменить</button> <button type="button" className="linkish" disabled={busy} onClick={() => { if (window.confirm(`Удалить зал «${h.name}»? Свободные даты зала тоже удалятся.`)) void run(() => api(`${base}/halls/${encodeURIComponent(h.id)}`, { method: "DELETE" }), loadHalls, "halls"); }}>Удалить</button></p> : null}
                  </div>
                )}
                <div className="dashboard-action-meta">
                  <span className="chip chip-glass">Зал</span>
                  <Link className="btn secondary" href={`/venues/${venueId}`}>
                    Витрина
                  </Link>
                  <Link className="btn secondary" href={`/venues/${venueId}/share`}>
                    Поделиться / QR
                  </Link>
                </div>
              </article>
            </li>
          ))}
        </ul>
      ) : null}
      {!loading && !hallsError && halls.length === 0 ? (
        <p className={canManage ? "timeline" : "timeline dashboard-empty"}>{canManage ? "Пока нет залов — добавьте первый ниже." : "Залы ещё не заведены."}</p>
      ) : null}
      {canManage ? (
        <form className="cabinet-inline-form" onSubmit={(e) => void addHall(e)}>
          <label>
            Новый зал
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Основной зал, Loft, Терраса…"
              disabled={busy || loading || hallsError}
              required
            />
          </label>
          <label>
            Вместимость
            <input
              type="number"
              min={1}
              value={capacity}
              onChange={(e) => setCapacity(e.target.value)}
              disabled={busy || loading || hallsError}
            />
          </label>
          {error ? <p role="alert" style={{ color: "var(--danger)" }}>{error}</p> : null}
          <button type="submit" disabled={busy || loading || hallsError}>
            {busy ? "Добавляем…" : "Добавить зал"}
          </button>
        </form>
      ) : null}
      <section className="venue-tariffs" aria-labelledby="venue-tariffs-heading">
        <h3 id="venue-tariffs-heading">Стоимость аренды</h3>
        <p className="timeline">Эта цена подставится в предложение по заявке — её можно изменить для каждой заявки. Без тарифа заказчик видит «Цена по запросу».</p>
        {tariffsLoading ? <p className="timeline">Загружаем тарифы…</p> : tariffsError ? (
          <div>
            <p role="alert">Не удалось загрузить тарифы</p>
            {tariffsRefreshWarning ? <p role="status">Изменения тарифов сохранены, но список не обновился.</p> : null}
            <button type="button" className="secondary" disabled={busy} onClick={() => void loadTariffs()}>Повторить загрузку тарифов</button>
          </div>
        ) : tariffs.length ? <ul className="dashboard-list">{tariffs.map((t) => <li key={t.id}>
          {canManage && tariffEditing === t.id ? (
            <form className="cabinet-inline-form" onSubmit={async (e) => { e.preventDefault(); const d = new FormData(e.currentTarget); if ((await run(() => api(`${base}/tariffs/${encodeURIComponent(t.id)}`, { method: "PATCH", body: JSON.stringify({ title: String(d.get("title") || "").trim(), honorarium_rub: Number(d.get("amount") || 0) }) }), loadTariffs, "tariffs")).saved) setTariffEditing(null); }}>
              <label>Название<input name="title" defaultValue={t.title} disabled={busy} required /></label>
              <label>Стоимость, ₽<input name="amount" type="number" min={1} defaultValue={t.honorarium_rub} disabled={busy} required /></label>
              <button type="submit" disabled={busy}>Сохранить</button>
              <button type="button" className="secondary" onClick={() => setTariffEditing(null)}>Отмена</button>
            </form>
          ) : <span>{t.title} · {money(t.honorarium_rub)}{canManage ? <> <button type="button" className="linkish" disabled={busy} onClick={() => setTariffEditing(t.id)}>Изменить</button> <button type="button" className="linkish" disabled={busy} onClick={() => { if (window.confirm(`Удалить тариф «${t.title}»?`)) void run(() => api(`${base}/tariffs/${encodeURIComponent(t.id)}`, { method: "DELETE" }), loadTariffs, "tariffs"); }}>Удалить</button></> : null}</span>}
        </li>)}</ul> : <p className="timeline">Тарифов пока нет.</p>}
        {canManage ? <form className="cabinet-inline-form" onSubmit={async (e) => { e.preventDefault(); if (!canManage || busy || tariffsLoading || tariffsError) return; const f = e.currentTarget; const d = new FormData(f); const title = String(d.get("title") || "").trim(); const amount = Number(d.get("amount") || 0); if (!title || !(amount > 0)) { setError("Укажите название тарифа и стоимость больше нуля"); return; } if ((await run(() => api(`${base}/tariffs`, { method: "POST", body: JSON.stringify({ title, honorarium_rub: amount }) }), loadTariffs, "tariffs")).saved) f.reset(); }}>
          <label>Тариф<input name="title" placeholder="Вечер до 23:00" disabled={busy || tariffsLoading || tariffsError} required /></label>
          <label>Стоимость, ₽<input name="amount" type="number" min={1} disabled={busy || tariffsLoading || tariffsError} required /></label>
          <button type="submit" disabled={busy || tariffsLoading || tariffsError}>Добавить тариф</button>
        </form> : null}
      </section>
    </DashboardWidget>
  );
}
