"use client";

import Link from "next/link";
import { FormEvent, useCallback, useEffect, useRef, useState } from "react";
import { api, ApiError, getActiveOrg, getToken, isWriteRole, trackClientEvent } from "@/lib/api";
import { money } from "@/lib/format";
import { readTariffPackage, type TariffPackageV1 } from "@/lib/tariffPackage";
import { confirmedTariffSnapshot, tariffSnapshotSignature, type TariffDraftScope, type TariffDraftSnapshot } from "@/lib/tariffDraftCoordinator";
import { TariffPackageDraftPanel, type TariffDraftMutationReceipt, type TariffDraftWriteBasis } from "../../tariff/TariffPackageDraftPanel";
import { consentRequest, disclosureSnapshotSignature, readTariffDisclosure, sameDisclosureScope, type TariffDisclosureRequest, type TariffDisclosureScope, type TariffDisclosureSnapshot } from "@/lib/tariffDisclosure";
import { TariffPackageDisclosurePanel, type TariffDisclosureReceipt } from "../../tariff/TariffPackageDisclosurePanel";
import { DashboardWidget } from "../../DashboardWidget";
import type { VenueHall } from "../types";

type Props = {
  venueId: string;
  venueName?: string;
  role: string;
};

type VenueTariff = { id: string; title: string; honorarium_rub: number; public_package?: unknown };
type VenueTariffRead = {
  id?: string;
  organization_id?: string;
  tariffs?: VenueTariff[];
  facts?: { completed_profile_booking_count?: unknown };
};
type PendingConsent = { id: string; acknowledged?: boolean; previousRevision?: string | null };

function confirmedHallList(value: unknown): value is VenueHall[] {
  return Array.isArray(value) && value.every(hall => hall && typeof hall.id === "string" && !!hall.id && typeof hall.name === "string" && typeof hall.capacity === "number" && Number.isFinite(hall.capacity))
    && new Set(value.map(hall => hall.id)).size === value.length;
}
function confirmedTariffList(value: VenueTariffRead, venueId: string): value is VenueTariffRead & { tariffs: VenueTariff[] } {
  return value.id === venueId && Array.isArray(value.tariffs)
    && value.tariffs.every(t => t && typeof t.id === "string" && !!t.id && typeof t.title === "string" && typeof t.honorarium_rub === "number" && Number.isFinite(t.honorarium_rub))
    && new Set(value.tariffs.map(t => t.id)).size === value.tariffs.length;
}

export function VenueHallsPanel(props: Props) {
  // A new venue must never inherit the previous venue's lists or edit drafts.
  return <VenueHallsPanelForVenue key={JSON.stringify([getActiveOrg(), props.venueId, props.role])} {...props} />;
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
  const canConsent = role === "owner" || role === "admin";
  const [editing, setEditing] = useState<string | null>(null);
  const [tariffs, setTariffs] = useState<VenueTariff[]>([]);
  const [completedProfileCount, setCompletedProfileCount] = useState<number | null>(null);
  const metricScopeInvalidated = useRef(false);
  const [tariffsLoading, setTariffsLoading] = useState(true);
  const [tariffsError, setTariffsError] = useState(false);
  const [tariffEditing, setTariffEditing] = useState<string | null>(null);
  const [hallsRefreshWarning, setHallsRefreshWarning] = useState(false);
  const [tariffsRefreshWarning, setTariffsRefreshWarning] = useState(false);
  const hallRead = useRef(0);
  const tariffRead = useRef(0);
  const mounted = useRef(false);
  const mutationInFlight = useRef(false);
  const [identity] = useState(() => ({ org: getActiveOrg(), token: getToken() }));
  const confirmedHalls = useRef<VenueHall[] | undefined>(undefined);
  const confirmedTariffs = useRef<VenueTariff[] | undefined>(undefined);
  // Keep the acknowledged package panel mounted through a failed refresh. The same
  // synchronous lock also excludes legacy CRUD and siblings until that GET succeeds.
  const packagePending = useRef<string | null>(null);
  const [pendingPackage, setPendingPackage] = useState<string | null>(null);
  const consentPending = useRef<PendingConsent | null>(null);
  const [pendingConsent, setPendingConsent] = useState<string | null>(null);
  const [activeConsent, setActiveConsent] = useState<string | null>(null);
  const [openingConsent, setOpeningConsent] = useState<string | null>(null);
  const disclosureGeneration = useRef(0);
  const disclosureRef = useRef(new Map<string, TariffDisclosureSnapshot>());
  const [disclosures, setDisclosures] = useState(() => new Map<string, TariffDisclosureSnapshot>());
  const [disclosureEpoch, setDisclosureEpoch] = useState(0);
  const legacyBusy = busy || pendingPackage !== null || pendingConsent !== null;
  const invalidateDisclosures = useCallback(() => {
    disclosureGeneration.current++;
    disclosureRef.current = new Map();
    setDisclosures(disclosureRef.current);
    setDisclosureEpoch(value => value + 1);
  }, []);
  const contextMatches = useCallback(() => mounted.current && identity.org === getActiveOrg() && identity.token === getToken(), [identity]);
  useEffect(() => {
    mounted.current = true;
    const onStorage = () => {
      if (contextMatches()) return;
      // A private metric is never retained across an account/workspace change,
      // even if the old in-flight read later resolves.
      metricScopeInvalidated.current = true;
      setCompletedProfileCount(null);
    };
    window.addEventListener("storage", onStorage);
    return () => { mounted.current = false; window.removeEventListener("storage", onStorage); };
  }, [contextMatches]);
  const readCompletedCount = useCallback((v: VenueTariffRead) => {
    if (!canManage || !identity.org || !identity.token || metricScopeInvalidated.current || !contextMatches()
      || v.id !== venueId || v.organization_id !== identity.org) return null;
    const value = v.facts?.completed_profile_booking_count;
    return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
  }, [canManage, identity, contextMatches, venueId]);

  const loadTariffs = useCallback(async () => {
    if (!venueId || consentPending.current !== null) return false;
    invalidateDisclosures();
    const version = ++tariffRead.current;
    confirmedTariffs.current = undefined;
    setCompletedProfileCount(null);
    setTariffsLoading(true);
    setTariffsError(false);
    try {
      const v = await api<VenueTariffRead>(`/venues/${encodeURIComponent(venueId)}`);
      if (version !== tariffRead.current || !contextMatches()) return false;
      setCompletedProfileCount(readCompletedCount(v));
      confirmedTariffs.current = confirmedTariffList(v, venueId) ? v.tariffs : undefined;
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
  }, [venueId, contextMatches, invalidateDisclosures, readCompletedCount]);
  useEffect(() => {
    void loadTariffs();
    return () => { tariffRead.current++; };
  }, [loadTariffs]);

  async function run(action: () => Promise<unknown>, after: () => Promise<boolean>, resource: "halls" | "tariffs") {
    if (!mounted.current || !canManage || !venueId || mutationInFlight.current || packagePending.current !== null || consentPending.current !== null || busy || (resource === "halls" ? loading || hallsError : tariffsLoading || tariffsError)) return { saved: false, refreshed: false };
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
      // Completed counts depend on current hall ownership. A hall mutation
      // invalidates the last profile count; do not invent a replacement or read again.
      if (resource === "halls") setCompletedProfileCount(null);
      invalidateDisclosures();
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
    if (!venueId || consentPending.current !== null) return false;
    invalidateDisclosures();
    const version = ++hallRead.current;
    confirmedHalls.current = undefined;
    setLoading(true);
    setHallsError(false);
    try {
      const res = await api<{ items: VenueHall[] }>(`/venues/${encodeURIComponent(venueId)}/halls`);
      if (version !== hallRead.current || !contextMatches()) return false;
      confirmedHalls.current = confirmedHallList(res.items) ? res.items : undefined;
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
  }, [venueId, contextMatches, invalidateDisclosures]);

  useEffect(() => {
    void loadHalls();
    return () => { hallRead.current++; };
  }, [loadHalls]);

  const packageContext = () => canManage && !!identity.org && !!identity.token && contextMatches();
  const tariffScope = (id: string): TariffDraftScope => ({ tariffKey: JSON.stringify([identity.org, venueId, id]), role: "venue" });
  function packageSnapshot(id: string): TariffDraftSnapshot {
    const tariff = packageContext() ? confirmedTariffs.current?.find(item => item.id === id) : undefined;
    return { ...tariffScope(id), state: readTariffPackage(tariff?.public_package, "venue"), confirmedHalls: packageContext() ? confirmedHalls.current : undefined };
  }
  function markPackagePending(id: string | null) {
    packagePending.current = id;
    if (mounted.current) setPendingPackage(id);
  }

  async function refreshPackage(id: string, scope: TariffDraftScope): Promise<TariffDraftSnapshot | null> {
    if (!packageContext() || packagePending.current !== id || scope.tariffKey !== tariffScope(id).tariffKey || scope.role !== "venue") return null;
    const hallGeneration = ++hallRead.current, tariffGeneration = ++tariffRead.current;
    setCompletedProfileCount(null);
    const [venueRead, hallReadResult] = await Promise.allSettled([
      api<VenueTariffRead>(base),
      api<{ items: VenueHall[] }>(`${base}/halls`),
    ]);
    if (!packageContext() || packagePending.current !== id || hallRead.current !== hallGeneration || tariffRead.current !== tariffGeneration) return null;
    setCompletedProfileCount(venueRead.status === "fulfilled" ? readCompletedCount(venueRead.value) : null);
    const nextHalls = hallReadResult.status === "fulfilled" && confirmedHallList(hallReadResult.value.items) ? hallReadResult.value.items : undefined;
    confirmedHalls.current = nextHalls;
    setHalls(nextHalls || []);
    setHallsError(nextHalls === undefined);
    setLoading(false);
    if (nextHalls !== undefined) setHallsRefreshWarning(false);
    const nextTariffs = venueRead.status === "fulfilled" && confirmedTariffList(venueRead.value, venueId) ? venueRead.value.tariffs : undefined;
    const nextTariff = nextTariffs?.find(item => item.id === id);
    const next: TariffDraftSnapshot = { ...scope, state: readTariffPackage(nextTariff?.public_package, "venue"), confirmedHalls: nextHalls };
    // A missing tariff or unknown/malformed response never replaces the active
    // panel with a false empty state. Keep its explicit acknowledged GET retry.
    confirmedTariffs.current = undefined;
    if (!nextTariffs || !nextTariff || nextHalls === undefined || !confirmedTariffSnapshot(next, scope)) return null;
    confirmedTariffs.current = nextTariffs;
    setTariffs(nextTariffs);
    setTariffsError(false);
    setTariffsLoading(false);
    setTariffsRefreshWarning(false);
    markPackagePending(null);
    return next;
  }

  async function writePackage(id: string, value: TariffPackageV1 | null, basis: TariffDraftWriteBasis): Promise<TariffDraftMutationReceipt> {
    const scope = tariffScope(id), current = packageSnapshot(id);
    if (!packageContext() || mutationInFlight.current || packagePending.current !== null || consentPending.current !== null || editing !== null || tariffEditing !== null
      || basis.tariffKey !== scope.tariffKey || basis.role !== scope.role || basis.snapshotSignature !== tariffSnapshotSignature(current)
      || basis.savedSignature !== JSON.stringify(current.state) || !confirmedTariffSnapshot(current, scope)) return { kind: "failed" };
    if (value === null ? current.state.kind !== "saved" : !confirmedTariffSnapshot({ ...current, state: readTariffPackage(value, "venue") }, scope)) return { kind: "failed" };
    mutationInFlight.current = true;
    markPackagePending(id);
    setBusy(true);
    try {
      try {
        await api(`${base}/tariffs/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify({ public_package: value }) });
      } catch {
        markPackagePending(null);
        return { kind: "failed" };
      }
      // Never turn an acknowledged write into a failed mutation because of a read.
      if (mounted.current) invalidateDisclosures();
      try {
        const refreshed = await refreshPackage(id, scope);
        return refreshed ? { kind: "acknowledged", refreshed } : { kind: "acknowledged" };
      } catch { return { kind: "acknowledged" }; }
    } finally {
      mutationInFlight.current = false;
      if (mounted.current) setBusy(false);
    }
  }

  async function retryPackage(id: string, scope: TariffDraftScope): Promise<TariffDraftSnapshot | null> {
    if (!packageContext() || mutationInFlight.current || packagePending.current !== id) return null;
    mutationInFlight.current = true;
    setBusy(true);
    try { return await refreshPackage(id, scope); }
    catch { return null; }
    finally { mutationInFlight.current = false; if (mounted.current) setBusy(false); }
  }

  const disclosureScope = (id: string): TariffDisclosureScope => ({ ...tariffScope(id), profileId: venueId, tariffId: id });
  const consentContext = (scope: TariffDisclosureScope) => canConsent && packageContext()
    && sameDisclosureScope(scope, disclosureScope(scope.tariffId))
    && confirmedHalls.current !== undefined && !!confirmedTariffs.current?.some(tariff => tariff.id === scope.tariffId);
  function setDisclosure(id: string, snapshot?: TariffDisclosureSnapshot) {
    const next = new Map(disclosureRef.current);
    if (snapshot) next.set(id, snapshot);
    else next.delete(id);
    disclosureRef.current = next;
    if (mounted.current) setDisclosures(next);
  }
  function markConsentPending(value: PendingConsent | null) {
    consentPending.current = value;
    if (mounted.current) setPendingConsent(value?.id ?? null);
  }
  const consentPath = (id: string) => `${base}/tariffs/${encodeURIComponent(id)}/package-disclosure`;

  async function readDisclosure(scope: TariffDisclosureScope): Promise<TariffDisclosureSnapshot | null> {
    if (!consentContext(scope)) return null;
    const id = scope.tariffId, generation = ++disclosureGeneration.current;
    const hallGeneration = hallRead.current, tariffGeneration = tariffRead.current;
    const stillCurrent = () => consentContext(scope) && generation === disclosureGeneration.current
      && hallGeneration === hallRead.current && tariffGeneration === tariffRead.current;
    try {
      const value = await api<unknown>(consentPath(id));
      if (!stillCurrent()) return null;
      const snapshot: TariffDisclosureSnapshot = { scope, value, confirmedHalls: confirmedHalls.current };
      const state = readTariffDisclosure(value, scope, snapshot.confirmedHalls);
      if (state.kind !== "ready" && state.kind !== "unavailable") { setDisclosure(id); return null; }
      const pending = consentPending.current;
      // PUT always rotates the opaque revision. The pre-write revision is not a
      // confirmed refresh after acknowledgment, even if a delayed GET is 200.
      const nextRevision = state.kind === "ready" ? state.revision : (value as { revision?: unknown }).revision;
      if (pending?.id === id && pending.acknowledged && (typeof nextRevision !== "string" || nextRevision === pending.previousRevision)) {
        setDisclosure(id);
        return null;
      }
      setDisclosure(id, snapshot);
      if (pending?.id === id) markConsentPending(null);
      return snapshot;
    } catch {
      if (stillCurrent()) setDisclosure(id);
      return null;
    }
  }

  async function refreshDisclosure(scope: TariffDisclosureScope, opening = false): Promise<TariffDisclosureSnapshot | null> {
    const id = scope.tariffId;
    if (!consentContext(scope) || mutationInFlight.current || packagePending.current !== null ||
      (consentPending.current !== null && consentPending.current.id !== id) || editing !== null || tariffEditing !== null) return null;
    // Reopening a pending acknowledged panel preserves its explicit GET-only retry.
    if (opening && consentPending.current?.id === id) return null;
    mutationInFlight.current = true;
    setBusy(true);
    setActiveConsent(id);
    if (opening) { setOpeningConsent(id); setDisclosure(id); }
    try { return await readDisclosure(scope); }
    finally {
      mutationInFlight.current = false;
      if (mounted.current) { setBusy(false); setActiveConsent(null); setOpeningConsent(null); }
    }
  }

  async function changeDisclosure(request: TariffDisclosureRequest, basis: TariffDisclosureScope & { snapshotSignature: string }): Promise<TariffDisclosureReceipt> {
    const scope = disclosureScope(basis.tariffId), id = scope.tariffId;
    const snapshot = disclosureRef.current.get(id);
    if (!consentContext(scope) || !sameDisclosureScope(scope, basis) || !snapshot || !sameDisclosureScope(scope, snapshot.scope) ||
      basis.snapshotSignature !== disclosureSnapshotSignature(snapshot) || basis.snapshotSignature !== disclosureSnapshotSignature({ ...snapshot, confirmedHalls: confirmedHalls.current }) || mutationInFlight.current || packagePending.current !== null || consentPending.current !== null || editing !== null || tariffEditing !== null) return { kind: "failed" };
    const state = readTariffDisclosure(snapshot.value, scope, confirmedHalls.current);
    const expected = consentRequest(state, request.enabled);
    if (state.kind !== "ready" || !expected || JSON.stringify(expected) !== JSON.stringify(request)) return { kind: "failed" };
    mutationInFlight.current = true;
    markConsentPending({ id });
    setBusy(true);
    setActiveConsent(id);
    try {
      try {
        const receipt = await api<{ enabled?: boolean }>(consentPath(id), { method: "PUT", body: JSON.stringify(request) });
        if (receipt.enabled !== request.enabled) { setDisclosure(id); return { kind: "failed" }; }
      } catch (error) {
        setDisclosure(id);
        return { kind: error instanceof ApiError && error.status === 409 ? "conflict" : "failed" };
      }
      markConsentPending({ id, acknowledged: true, previousRevision: state.revision });
      // The acknowledged PUT must remain acknowledged regardless of the read.
      try {
        const refreshed = await readDisclosure(scope);
        return refreshed ? { kind: "acknowledged", enabled: request.enabled, refreshed } : { kind: "acknowledged", enabled: request.enabled };
      } catch { return { kind: "acknowledged", enabled: request.enabled }; }
    } finally {
      mutationInFlight.current = false;
      if (mounted.current) { setBusy(false); setActiveConsent(null); }
    }
  }

  async function addHall(e: FormEvent) {
    e.preventDefault();
    if (!canManage || !venueId || legacyBusy || loading || hallsError) return;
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
      {canManage ? <p className="timeline" data-testid="venue-completed-profile-booking-count">
        <strong>Завершённые сделки этой площадки в Букере: {completedProfileCount !== null && !metricScopeInvalidated.current && contextMatches() ? completedProfileCount.toLocaleString("ru-RU") : "Нет данных"}</strong>
      </p> : null}
      {loading ? <p className="timeline">Загружаем залы…</p> : null}
      {!loading && hallsError ? (
        <div>
          <p role="alert">Не удалось загрузить залы</p>
          {hallsRefreshWarning ? <p role="status">Изменения залов сохранены, но список не обновился.</p> : null}
          <button type="button" className="secondary" disabled={legacyBusy} onClick={() => void loadHalls()}>Повторить загрузку залов</button>
        </div>
      ) : null}
      {!loading && !hallsError && halls.length > 0 ? (
        <ul className="dashboard-list">
          {halls.map((h) => (
            <li key={h.id}>
              <article className="dashboard-action-card hall-card">
                {canManage && editing === h.id ? (
                  <form className="cabinet-inline-form" onSubmit={async (e) => { e.preventDefault(); const d = new FormData(e.currentTarget); if ((await run(() => api(`${base}/halls/${encodeURIComponent(h.id)}`, { method: "PATCH", body: JSON.stringify({ name: String(d.get("name") || "").trim(), capacity: Number(d.get("capacity") || 0) }) }), loadHalls, "halls")).saved) setEditing(null); }}>
                    <label>Название<input name="name" defaultValue={h.name} disabled={legacyBusy} required /></label>
                    <label>Вместимость<input name="capacity" type="number" min={1} defaultValue={h.capacity} disabled={legacyBusy} required /></label>
                    <button type="submit" disabled={legacyBusy}>Сохранить</button>
                    <button type="button" className="secondary" onClick={() => setEditing(null)}>Отмена</button>
                  </form>
                ) : (
                  <div>
                    <strong>{h.name}</strong>
                    <p className="timeline">Вместимость: {h.capacity} гостей</p>
                    {canManage ? <p><button type="button" className="linkish" disabled={legacyBusy} onClick={() => setEditing(h.id)}>Изменить</button> <button type="button" className="linkish" disabled={legacyBusy} onClick={() => { if (window.confirm(`Удалить зал «${h.name}»? Свободные даты зала тоже удалятся.`)) void run(() => api(`${base}/halls/${encodeURIComponent(h.id)}`, { method: "DELETE" }), loadHalls, "halls"); }}>Удалить</button></p> : null}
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
              disabled={legacyBusy || loading || hallsError}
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
              disabled={legacyBusy || loading || hallsError}
            />
          </label>
          {error ? <p role="alert" style={{ color: "var(--danger)" }}>{error}</p> : null}
          <button type="submit" disabled={legacyBusy || loading || hallsError}>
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
            <button type="button" className="secondary" disabled={legacyBusy} onClick={() => void loadTariffs()}>Повторить загрузку тарифов</button>
          </div>
        ) : tariffs.length ? <ul className="dashboard-list">{tariffs.map((t) => <li key={t.id}>
          {canManage && tariffEditing === t.id ? (
            <form className="cabinet-inline-form" onSubmit={async (e) => { e.preventDefault(); const d = new FormData(e.currentTarget); if ((await run(() => api(`${base}/tariffs/${encodeURIComponent(t.id)}`, { method: "PATCH", body: JSON.stringify({ title: String(d.get("title") || "").trim(), honorarium_rub: Number(d.get("amount") || 0) }) }), loadTariffs, "tariffs")).saved) setTariffEditing(null); }}>
              <label>Название<input name="title" defaultValue={t.title} disabled={legacyBusy} required /></label>
              <label>Стоимость, ₽<input name="amount" type="number" min={1} defaultValue={t.honorarium_rub} disabled={legacyBusy} required /></label>
              <button type="submit" disabled={legacyBusy}>Сохранить</button>
              <button type="button" className="secondary" onClick={() => setTariffEditing(null)}>Отмена</button>
            </form>
          ) : <span>{t.title} · {money(t.honorarium_rub)}{canManage ? <> <button type="button" className="linkish" disabled={legacyBusy} onClick={() => setTariffEditing(t.id)}>Изменить</button> <button type="button" className="linkish" disabled={legacyBusy} onClick={() => { if (window.confirm(`Удалить тариф «${t.title}»?`)) void run(() => api(`${base}/tariffs/${encodeURIComponent(t.id)}`, { method: "DELETE" }), loadTariffs, "tariffs"); }}>Удалить</button></> : null}</span>}
          {canManage ? <details style={{ minWidth: 0, marginTop: 10 }}>
            <summary>Черновик пакета тарифа</summary>
            <fieldset disabled={legacyBusy && pendingPackage !== t.id || editing !== null || tariffEditing !== null} style={{ minWidth: 0, padding: 0, margin: "10px 0 0", border: 0 }}>
              <TariffPackageDraftPanel snapshot={packageSnapshot(t.id)} onSave={(value, basis) => writePackage(t.id, value, basis)} onClear={basis => writePackage(t.id, null, basis)} onRefresh={scope => retryPackage(t.id, scope)} />
            </fieldset>
          </details> : null}
          {canConsent ? <details style={{ minWidth: 0, marginTop: 10 }} onToggle={event => { if (event.currentTarget.open) void refreshDisclosure(disclosureScope(t.id), true); }}>
            <summary>Согласие на показ пакета</summary>
            {openingConsent === t.id ? <p role="status">Загружаем актуальный предпросмотр…</p> : null}
            <fieldset disabled={legacyBusy && pendingConsent !== t.id && activeConsent !== t.id || openingConsent === t.id || editing !== null || tariffEditing !== null} style={{ minWidth: 0, padding: 0, margin: "10px 0 0", border: 0 }}>
              <TariffPackageDisclosurePanel key={disclosureEpoch} scope={disclosureScope(t.id)} memberRole={role} snapshot={disclosures.get(t.id)} onChange={changeDisclosure} onRefresh={scope => refreshDisclosure(scope)} />
            </fieldset>
          </details> : null}
        </li>)}</ul> : <p className="timeline">Тарифов пока нет.</p>}
        {canManage ? <form className="cabinet-inline-form" onSubmit={async (e) => { e.preventDefault(); if (!canManage || legacyBusy || tariffsLoading || tariffsError) return; const f = e.currentTarget; const d = new FormData(f); const title = String(d.get("title") || "").trim(); const amount = Number(d.get("amount") || 0); if (!title || !(amount > 0)) { setError("Укажите название тарифа и стоимость больше нуля"); return; } if ((await run(() => api(`${base}/tariffs`, { method: "POST", body: JSON.stringify({ title, honorarium_rub: amount }) }), loadTariffs, "tariffs")).saved) f.reset(); }}>
          <label>Тариф<input name="title" placeholder="Вечер до 23:00" disabled={legacyBusy || tariffsLoading || tariffsError} required /></label>
          <label>Стоимость, ₽<input name="amount" type="number" min={1} disabled={legacyBusy || tariffsLoading || tariffsError} required /></label>
          <button type="submit" disabled={legacyBusy || tariffsLoading || tariffsError}>Добавить тариф</button>
        </form> : null}
      </section>
    </DashboardWidget>
  );
}
