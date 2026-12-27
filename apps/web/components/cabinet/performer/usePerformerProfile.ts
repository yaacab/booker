"use client";

import { FormEvent, useCallback, useEffect, useRef, useState } from "react";
import { api, getActiveOrg, getToken, isWriteRole, trackClientEvent } from "@/lib/api";
import { readTariffPackage, type TariffPackageV1 } from "@/lib/tariffPackage";
import { confirmedTariffSnapshot, tariffSnapshotSignature, type TariffDraftScope, type TariffDraftSnapshot } from "@/lib/tariffDraftCoordinator";
import type { TariffDraftMutationReceipt, TariffDraftWriteBasis } from "../tariff/TariffPackageDraftPanel";
import type { PerformerArtistProfile, PerformerCalendarTarget } from "./types";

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
  }, [orgId, readProfile]);

  useEffect(() => {
    void reload();
    return () => { readGeneration.current++; };
  }, [reload]);

  function selectArtist(nextId: string) {
    if (!nextId || nextId === artistId || tariffBusy || !artistTargets.some(item => item.resource_id === nextId)) return;
    const generation = ++readGeneration.current;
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
    addTariff,
  };
}
