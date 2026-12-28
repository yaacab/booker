"use client";

import { FormEvent, useCallback, useEffect, useRef, useState } from "react";
import { api, ApiError, getActiveOrg, getToken, isWriteRole, trackClientEvent } from "@/lib/api";
import { readTariffPackage, type TariffPackageV1 } from "@/lib/tariffPackage";
import { confirmedTariffSnapshot, tariffSnapshotSignature, type TariffDraftScope, type TariffDraftSnapshot } from "@/lib/tariffDraftCoordinator";
import { consentRequest, disclosureSnapshotSignature, readTariffDisclosure, type TariffDisclosureScope, type TariffDisclosureSnapshot, type TariffDisclosureRequest } from "@/lib/tariffDisclosure";
import type { TariffDisclosureReceipt } from "../tariff/TariffPackageDisclosurePanel";
import type { TariffDraftMutationReceipt, TariffDraftWriteBasis } from "../tariff/TariffPackageDraftPanel";
import type { PerformerArtistProfile, PerformerCalendarTarget } from "./types";

type DisclosureEntry = { version: number; loading: boolean; snapshot?: TariffDisclosureSnapshot; tariffSignature?: string };
const canReviewDisclosure = (role: string) => role === "owner" || role === "admin";
function disclosureTariffSignature(page: PerformerArtistProfile, id: string): string | null {
  const tariff = page.tariffs.find(t => t.id === id);
  return tariff ? JSON.stringify([tariff.id, tariff.title, tariff.honorarium_rub, readTariffPackage(tariff.public_package, "artist")]) : null;
}

type PackageReadScope = { orgId: string; artistId: string; tariffId: string; token: string; generation: number };

function artistPackageSnapshot(orgId: string, page: PerformerArtistProfile, tariffId: string): TariffDraftSnapshot | null {
  const tariff = page.tariffs.find(item => item.id === tariffId);
  if (!tariff) return null;
  return { tariffKey: JSON.stringify([orgId, page.id, tariff.id]), role: "artist", state: readTariffPackage(tariff.public_package, "artist") };
}

const selectedArtistKey = (orgId: string) => `booker.performer.selectedArtist.${orgId}`;

export function usePerformerProfile(orgId: string, role: string) {
  const [selection, setSelection] = useState<{ orgId: string; artistId: string; targets: PerformerCalendarTarget[] } | null>(null);
  const [loadedProfile, setLoadedProfile] = useState<{ orgId: string; value: PerformerArtistProfile } | null>(null);
  const [loading, setLoading] = useState(true);
  const [tariffBusy, setTariffBusy] = useState(false);
  const [error, setError] = useState("");
  const readGeneration = useRef(0);
  const packageOperation = useRef<PackageReadScope | null>(null);
  const disclosureSerial = useRef(0);
  const disclosureEntriesRef = useRef<Record<string, DisclosureEntry>>({});
  const [disclosureEntries, setDisclosureEntries] = useState<Record<string, DisclosureEntry>>({});
  const setDisclosureEntry = useCallback((key: string, entry: DisclosureEntry) => {
    disclosureEntriesRef.current = { ...disclosureEntriesRef.current, [key]: entry };
    setDisclosureEntries(disclosureEntriesRef.current);
  }, []);
  const clearDisclosures = useCallback(() => {
    disclosureEntriesRef.current = {};
    setDisclosureEntries({});
  }, []);
  function invalidateDisclosures() {
    const next: Record<string, DisclosureEntry> = {};
    for (const key of Object.keys(disclosureEntriesRef.current)) {
      next[key] = { version: ++disclosureSerial.current, loading: false };
    }
    disclosureEntriesRef.current = next;
    setDisclosureEntries(next);
  }
  const currentOrg = useRef(orgId);
  currentOrg.current = orgId;
  const artistId = selection?.orgId === orgId ? selection.artistId : "";
  const artistTargets = selection?.orgId === orgId ? selection.targets : [];
  const profile = !loading && loadedProfile?.orgId === orgId && loadedProfile.value.id === artistId ? loadedProfile.value : null;
  const latestProfile = useRef({ orgId, artistId, role, profile });
  latestProfile.current = { orgId, artistId, role, profile };

  const readProfile = useCallback(async (id: string, generation: number) => {
    try {
      const page = await api<PerformerArtistProfile>(`/artists/${encodeURIComponent(id)}`);
      if (generation !== readGeneration.current || currentOrg.current !== orgId) return;
      if (page.id !== id) throw new Error("Не удалось загрузить выбранную витрину");
      setLoadedProfile({ orgId, value: page });
      setError("");
    } catch (err) {
      if (generation !== readGeneration.current || currentOrg.current !== orgId) return;
      setError(err instanceof Error ? err.message : "Не удалось загрузить витрину");
      setLoadedProfile(null);
    } finally {
      if (generation === readGeneration.current && currentOrg.current === orgId) setLoading(false);
    }
  }, [orgId]);

  const reload = useCallback(async () => {
    if (!orgId || currentOrg.current !== orgId) return;
    const generation = ++readGeneration.current;
    clearDisclosures();
    setLoading(true);
    setLoadedProfile(null);
    setError("");
    try {
      const targets = await api<{ items: PerformerCalendarTarget[] }>(
        `/organizations/${encodeURIComponent(orgId)}/calendar-targets`,
      );
      if (generation !== readGeneration.current || currentOrg.current !== orgId) return;
      const artists = targets.items.filter((t) => t.resource_type === "artist");
      if (!artists.length) {
        setSelection({ orgId, artistId: "", targets: [] });
        return;
      }
      const stored =
        typeof window !== "undefined" ? window.localStorage.getItem(selectedArtistKey(orgId)) : null;
      const selected = artists.find((item) => item.resource_id === stored) || artists[0];
      setSelection({ orgId, artistId: selected.resource_id, targets: artists });
      if (typeof window !== "undefined") {
        window.localStorage.setItem(selectedArtistKey(orgId), selected.resource_id);
      }
      await readProfile(selected.resource_id, generation);
    } catch (err) {
      if (generation !== readGeneration.current || currentOrg.current !== orgId) return;
      setSelection(null);
      setError(err instanceof Error ? err.message : "Не удалось загрузить витрину");
    } finally {
      if (generation === readGeneration.current && currentOrg.current === orgId) setLoading(false);
    }
  }, [orgId, readProfile, clearDisclosures]);

  useEffect(() => {
    void reload();
    return () => { readGeneration.current++; };
  }, [reload]);

  function selectArtist(nextId: string) {
    if (!nextId || nextId === artistId || tariffBusy || !artistTargets.some(item => item.resource_id === nextId)) return;
    const generation = ++readGeneration.current;
    clearDisclosures();
    setSelection({ orgId, artistId: nextId, targets: artistTargets });
    setLoadedProfile(null);
    setLoading(true);
    setError("");
    if (typeof window !== "undefined") {
      window.localStorage.setItem(selectedArtistKey(orgId), nextId);
    }
    void readProfile(nextId, generation);
  }

  function retryProfile() {
    if (loading || tariffBusy) return;
    if (!artistId) { void reload(); return; }
    const generation = ++readGeneration.current;
    setLoading(true);
    setError("");
    setLoadedProfile(null);
    void readProfile(artistId, generation);
  }

  function packageSnapshot(tariffId: string) {
    return profile ? artistPackageSnapshot(orgId, profile, tariffId) : null;
  }

  function capturePackageScope(tariffId: string, expected: TariffDraftScope): PackageReadScope | null {
    const current = latestProfile.current;
    const token = getToken();
    if (!token || getActiveOrg() !== orgId || currentOrg.current !== orgId || current.orgId !== orgId ||
      current.artistId !== artistId || !current.profile || !isWriteRole(current.role)) return null;
    const snapshot = artistPackageSnapshot(orgId, current.profile, tariffId);
    if (!snapshot || expected.role !== snapshot.role || expected.tariffKey !== snapshot.tariffKey) return null;
    return { orgId, artistId, tariffId, token, generation: readGeneration.current };
  }

  function currentPackageScope(scope: PackageReadScope) {
    const current = latestProfile.current;
    return currentOrg.current === scope.orgId && current.orgId === scope.orgId && current.artistId === scope.artistId &&
      current.profile?.id === scope.artistId && current.profile.tariffs.some(item => item.id === scope.tariffId) &&
      readGeneration.current === scope.generation && isWriteRole(current.role) &&
      getToken() === scope.token && getActiveOrg() === scope.orgId;
  }

  function packageIoBusy() {
    return packageOperation.current !== null && currentPackageScope(packageOperation.current);
  }

  // Keep this widget mounted on a failed package read. A confirmed PATCH is not
  // a failed mutation just because its follow-up GET could not refresh the UI.
  async function readPackage(scope: PackageReadScope): Promise<TariffDraftSnapshot | null> {
    try {
      if (!currentPackageScope(scope)) return null;
      const page = await api<PerformerArtistProfile>(`/artists/${encodeURIComponent(scope.artistId)}`);
      if (!currentPackageScope(scope) || page.id !== scope.artistId) return null;
      const snapshot = artistPackageSnapshot(scope.orgId, page, scope.tariffId);
      if (!snapshot) return null;
      latestProfile.current = { ...latestProfile.current, profile: page };
      setLoadedProfile({ orgId: scope.orgId, value: page });
      return snapshot;
    } catch { return null; }
  }

  async function refreshTariffPackage(tariffId: string, expected: TariffDraftScope): Promise<TariffDraftSnapshot | null> {
    const scope = capturePackageScope(tariffId, expected);
    if (!scope || tariffBusy || packageIoBusy()) return null;
    packageOperation.current = scope;
    try { return await readPackage(scope); }
    finally { if (packageOperation.current === scope) packageOperation.current = null; }
  }

  async function updateTariffPackage(tariffId: string, value: TariffPackageV1 | null, basis: TariffDraftWriteBasis): Promise<TariffDraftMutationReceipt> {
    const scope = capturePackageScope(tariffId, basis);
    const current = latestProfile.current.profile;
    if (!scope || !current || tariffBusy || packageIoBusy()) return { kind: "failed" };
    const snapshot = artistPackageSnapshot(scope.orgId, current, tariffId);
    if (!snapshot || !confirmedTariffSnapshot(snapshot, basis) ||
      basis.savedSignature !== JSON.stringify(snapshot.state) || basis.snapshotSignature !== tariffSnapshotSignature(snapshot) ||
      (value === null ? snapshot.state.kind !== "saved" : readTariffPackage(value, "artist").kind !== "saved")) return { kind: "failed" };

    packageOperation.current = scope;
    invalidateDisclosures();
    setTariffBusy(true);
    try {
      await api(`/artists/${encodeURIComponent(scope.artistId)}/tariffs/${encodeURIComponent(scope.tariffId)}`, {
        method: "PATCH", body: JSON.stringify({ public_package: value }),
      });
      const refreshed = await readPackage(scope);
      return { kind: "acknowledged", ...(refreshed ? { refreshed } : {}) };
    } catch { return { kind: "failed" }; }
    finally { if (packageOperation.current === scope) packageOperation.current = null; setTariffBusy(false); }
  }

  function disclosureScope(tariffId: string): TariffDisclosureScope | null {
    const snapshot = packageSnapshot(tariffId);
    return snapshot && canReviewDisclosure(role)
      ? { tariffKey: snapshot.tariffKey, role: "artist", profileId: artistId, tariffId } : null;
  }

  function disclosureView(tariffId: string) {
    const scope = disclosureScope(tariffId);
    if (!scope || !profile) return null;
    const entry = disclosureEntries[scope.tariffKey];
    const tariffSignature = disclosureTariffSignature(profile, tariffId);
    return {
      scope, key: JSON.stringify([scope.tariffKey, entry?.version, tariffSignature]),
      loading: entry?.loading ?? false,
      snapshot: entry?.tariffSignature === tariffSignature ? entry?.snapshot : undefined,
    };
  }

  function captureDisclosureScope(expected: TariffDisclosureScope): PackageReadScope | null {
    if (!canReviewDisclosure(latestProfile.current.role) || expected.profileId !== artistId) return null;
    return capturePackageScope(expected.tariffId, expected);
  }

  function currentDisclosureScope(scope: PackageReadScope, expected: TariffDisclosureScope, version: number) {
    return currentPackageScope(scope) && canReviewDisclosure(latestProfile.current.role) &&
      expected.role === "artist" && expected.profileId === scope.artistId && expected.tariffId === scope.tariffId &&
      expected.tariffKey === JSON.stringify([scope.orgId, scope.artistId, scope.tariffId]) &&
      disclosureEntriesRef.current[expected.tariffKey]?.version === version;
  }

  function disclosureMatchesTariff(value: unknown, expected: TariffDisclosureScope): boolean {
    const state = readTariffDisclosure(value, expected);
    if (state.kind === "unavailable") return true;
    if (state.kind !== "ready") return false;
    const tariff = latestProfile.current.profile?.tariffs.find(t => t.id === expected.tariffId);
    if (!tariff || tariff.title !== state.preview.title || tariff.honorarium_rub !== state.preview.honorarium_rub) return false;
    const current = readTariffPackage(tariff.public_package, "artist");
    return current.kind === "saved" && JSON.stringify(current.value) === JSON.stringify(state.preview.public_package);
  }

  function disclosurePath(scope: PackageReadScope) {
    return `/artists/${encodeURIComponent(scope.artistId)}/tariffs/${encodeURIComponent(scope.tariffId)}/package-disclosure`;
  }

  async function readDisclosure(scope: PackageReadScope, expected: TariffDisclosureScope, version: number): Promise<TariffDisclosureSnapshot | null> {
    try {
      if (!currentDisclosureScope(scope, expected, version)) return null;
      const value = await api<unknown>(disclosurePath(scope), { cache: "no-store" });
      if (!currentDisclosureScope(scope, expected, version)) return null;
      const read = readTariffDisclosure(value, expected);
      if (read.kind !== "ready" && read.kind !== "unavailable") return null;
      if (!disclosureMatchesTariff(value, expected)) {
        // The owner may have edited the tariff elsewhere. Read the actual profile
        // once before permitting review; never accept a mismatched preview.
        await readPackage(scope);
        if (!currentDisclosureScope(scope, expected, version) || !disclosureMatchesTariff(value, expected)) return null;
      }
      const page = latestProfile.current.profile;
      const tariffSignature = page && disclosureTariffSignature(page, scope.tariffId);
      if (!tariffSignature) return null;
      const snapshot = { scope: { tariffKey: expected.tariffKey, role: expected.role, profileId: expected.profileId, tariffId: expected.tariffId }, value };
      setDisclosureEntry(expected.tariffKey, { version, loading: false, snapshot, tariffSignature });
      return snapshot;
    } catch { return null; }
  }

  async function refreshTariffDisclosure(expected: TariffDisclosureScope): Promise<TariffDisclosureSnapshot | null> {
    const scope = captureDisclosureScope(expected);
    if (!scope || tariffBusy || packageIoBusy()) return null;
    let entry = disclosureEntriesRef.current[expected.tariffKey];
    if (!entry) {
      entry = { version: ++disclosureSerial.current, loading: false };
      setDisclosureEntry(expected.tariffKey, entry);
    }
    packageOperation.current = scope;
    try { return await readDisclosure(scope, expected, entry.version); }
    finally { if (packageOperation.current === scope) packageOperation.current = null; }
  }

  async function openTariffDisclosure(expected: TariffDisclosureScope) {
    if (!captureDisclosureScope(expected)) return;
    const key = expected.tariffKey;
    const existing = disclosureEntriesRef.current[key];
    if (existing?.loading || packageIoBusy() && packageOperation.current?.tariffId === expected.tariffId) return;
    const version = ++disclosureSerial.current;
    setDisclosureEntry(key, { version, loading: true });
    await refreshTariffDisclosure(expected);
    const entry = disclosureEntriesRef.current[key];
    if (entry?.version === version && entry.loading) setDisclosureEntry(key, { version, loading: false });
  }

  async function changeTariffDisclosure(request: TariffDisclosureRequest, basis: TariffDisclosureScope & {snapshotSignature: string}): Promise<TariffDisclosureReceipt> {
    const scope = captureDisclosureScope(basis);
    const entry = disclosureEntriesRef.current[basis.tariffKey];
    const page = latestProfile.current.profile;
    if (!scope || !entry?.snapshot || !page || tariffBusy || packageIoBusy() ||
      entry.tariffSignature !== disclosureTariffSignature(page, basis.tariffId) ||
      basis.snapshotSignature !== disclosureSnapshotSignature(entry.snapshot) ||
      !disclosureMatchesTariff(entry.snapshot.value, basis)) return { kind: "conflict" };
    const expected = consentRequest(readTariffDisclosure(entry.snapshot.value, basis), request.enabled);
    if (!expected || JSON.stringify(expected) !== JSON.stringify(request)) return { kind: "conflict" };

    packageOperation.current = scope;
    setTariffBusy(true);
    let acknowledged = false;
    let refreshed: TariffDisclosureSnapshot | null = null;
    try {
      const result = await api<{enabled: boolean}>(disclosurePath(scope), {
        method: "PUT", body: JSON.stringify(expected),
      });
      if (result?.enabled !== expected.enabled) return { kind: "failed" };
      acknowledged = true;
      refreshed = await readDisclosure(scope, basis, entry.version);
      return { kind: "acknowledged", enabled: expected.enabled, ...(refreshed ? { refreshed } : {}) };
    } catch (err) {
      if (acknowledged) return { kind: "acknowledged", enabled: expected.enabled };
      return { kind: err instanceof ApiError && err.status === 409 ? "conflict" : "failed" };
    } finally {
      if (!refreshed && currentDisclosureScope(scope, basis, entry.version)) {
        setDisclosureEntry(basis.tariffKey, { version: entry.version, loading: false });
      }
      if (packageOperation.current === scope) packageOperation.current = null;
      setTariffBusy(false);
    }
  }

  async function addTariff(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!profile || tariffBusy || packageIoBusy() || !isWriteRole(role)) return;
    const form = e.currentTarget;
    const data = new FormData(form);
    const title = String(data.get("title") || "").trim();
    const honorarium = Number(data.get("honorarium") || 0);
    if (!title || honorarium <= 0) {
      setError("Укажите название тарифа и гонорар");
      return;
    }
    invalidateDisclosures();
    setTariffBusy(true);
    setError("");
    try {
      await api(`/artists/${encodeURIComponent(artistId)}/tariffs`, {
        method: "POST",
        body: JSON.stringify({ title, honorarium_rub: honorarium, hours: 2 }),
      });
      trackClientEvent("cabinet.tariff_added", { artist_id: artistId });
      form.reset();
      await reload();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Не удалось добавить тариф");
    } finally {
      setTariffBusy(false);
    }
  }

  async function updateTariff(id: string, patch: { title?: string; honorarium_rub?: number }) {
    if (!profile || tariffBusy || packageIoBusy() || !isWriteRole(role)) return false;
    if (patch.title !== undefined && !patch.title.trim()) { setError("Название тарифа не может быть пустым"); return false; }
    if (patch.honorarium_rub !== undefined && !(patch.honorarium_rub > 0)) { setError("Гонорар должен быть больше нуля"); return false; }
    invalidateDisclosures();
    setTariffBusy(true);
    setError("");
    try {
      await api(`/artists/${encodeURIComponent(artistId)}/tariffs/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify(patch) });
      await reload();
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : "Не удалось сохранить тариф");
      return false;
    } finally {
      setTariffBusy(false);
    }
  }

  async function deleteTariff(id: string) {
    if (!profile || tariffBusy || packageIoBusy() || !isWriteRole(role)) return;
    invalidateDisclosures();
    setTariffBusy(true);
    setError("");
    try {
      await api(`/artists/${encodeURIComponent(artistId)}/tariffs/${encodeURIComponent(id)}`, { method: "DELETE" });
      await reload();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Не удалось удалить тариф");
    } finally {
      setTariffBusy(false);
    }
  }

  async function updateRider(fields: { format?: string; lineup?: string; tech?: string; travel?: string }) {
    if (!profile || tariffBusy || packageIoBusy() || !isWriteRole(role)) return false;
    invalidateDisclosures();
    setTariffBusy(true);
    setError("");
    try {
      const rider = {
        ...profile.rider,
        ...Object.fromEntries(
          Object.entries(fields)
            .map(([key, value]) => [key, String(value || "").trim()])
            .filter(([, value]) => Boolean(value)),
        ),
      };
      await api(`/artists/${encodeURIComponent(artistId)}`, {
        method: "PATCH",
        body: JSON.stringify({ rider_json: JSON.stringify(rider) }),
      });
      await reload();
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : "Не удалось сохранить райдер");
      return false;
    } finally {
      setTariffBusy(false);
    }
  }

  async function savePublicationEvidence(input: {
    media_url: string;
    media_source_url: string;
    media_rights_status: "owned" | "licensed" | "official_permission";
    calendar_days: number;
  }) {
    if (!artistId || !isWriteRole(role)) return false;
    setTariffBusy(true);
    setError("");
    try {
      const through = new Date(Date.now() + Math.max(30, input.calendar_days) * 86_400_000).toISOString();
      await api(`/artists/${encodeURIComponent(artistId)}/publication-evidence`, {
        method: "PUT",
        body: JSON.stringify({
          media_url: input.media_url.trim(),
          media_source_url: input.media_source_url.trim() || input.media_url.trim(),
          media_rights_status: input.media_rights_status,
          rights_attested: true,
          calendar_confirmed_through: through,
        }),
      });
      await reload();
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : "Не удалось сохранить доказательства публикации");
      return false;
    } finally {
      setTariffBusy(false);
    }
  }

  async function setPublicationEnabled(enabled: boolean) {
    if (!artistId || !isWriteRole(role) || !profile) return false;
    setTariffBusy(true);
    setError("");
    try {
      await api(`/artists/${encodeURIComponent(artistId)}/publication`, {
        method: "PUT",
        body: JSON.stringify({
          enabled,
          state_version: profile.publication_state_version ?? 0,
        }),
      });
      trackClientEvent(enabled ? "cabinet.publication_enabled" : "cabinet.publication_disabled", {
        artist_id: artistId,
      });
      await reload();
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : "Не удалось изменить публикацию");
      return false;
    } finally {
      setTariffBusy(false);
    }
  }

  async function requestVerification() {
    if (!artistId || !isWriteRole(role) || !profile) return false;
    setTariffBusy(true);
    setError("");
    try {
      await api(`/artists/${encodeURIComponent(artistId)}/verification-request`, {
        method: "POST",
        body: JSON.stringify({}),
      });
      trackClientEvent("cabinet.verification_requested", { artist_id: artistId });
      await reload();
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : "Не удалось отправить запрос на проверку");
      return false;
    } finally {
      setTariffBusy(false);
    }
  }

  return {
    artistId,
    artistTargets,
    selectArtist,
    profile,
    loading,
    tariffBusy,
    updateTariff,
    deleteTariff,
    updateRider,
    savePublicationEvidence,
    setPublicationEnabled,
    requestVerification,
    error,
    canManage: isWriteRole(role),
    publicHref: artistId ? `/artists/${artistId}` : null,
    reload,
    retryProfile,
    packageSnapshot,
    updateTariffPackage,
    refreshTariffPackage,
    disclosureView,
    openTariffDisclosure,
    refreshTariffDisclosure,
    changeTariffDisclosure,
    addTariff,
  };
}
