"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, getActiveOrg, getToken, isWriteRole, trackClientEvent } from "@/lib/api";
import type { VenueProfile } from "./types";

type Scope = { venueId: string; token: string | null; org: string | null };

function contextMatches(scope: Scope) {
  return getToken() === scope.token && getActiveOrg() === scope.org;
}

export function useVenueProfile(venueId: string, role: string) {
  const scope = useMemo(() => ({ venueId, token: getToken(), org: getActiveOrg() }), [venueId]);
  const currentScope = useRef<Scope | null>(null);
  const generation = useRef(0);
  const [read, setRead] = useState<{ scope: Scope; profile: VenueProfile | null; loading: boolean; error: string } | null>(null);
  const [invalidScope, setInvalidScope] = useState<Scope | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const changedContext = invalidScope === scope || !contextMatches(scope);
  const currentRead = read?.scope === scope && !changedContext ? read : null;
  const loading = Boolean(venueId) && !changedContext && (!currentRead || currentRead.loading);
  const profile = currentRead?.profile ?? null;

  const reload = useCallback(async () => {
    if (!scope.venueId || currentScope.current !== scope || !contextMatches(scope)) return;
    const version = ++generation.current;
    const isCurrent = () => currentScope.current === scope && generation.current === version && contextMatches(scope);
    setRead({ scope, profile: null, loading: true, error: "" });
    try {
      const page = await api<VenueProfile>(`/venues/${encodeURIComponent(scope.venueId)}`);
      if (!isCurrent()) return;
      setRead({ scope, profile: page, loading: false, error: "" });
      setError("");
    } catch (err) {
      if (!isCurrent()) return;
      setRead({ scope, profile: null, loading: false, error: err instanceof Error ? err.message : "Попробуйте ещё раз." });
    } finally {
      if (currentScope.current === scope && !contextMatches(scope)) setInvalidScope(scope);
    }
  }, [scope]);

  useEffect(() => {
    currentScope.current = scope;
    const onStorage = () => {
      if (contextMatches(scope)) return;
      generation.current++;
      setInvalidScope(scope);
    };
    window.addEventListener("storage", onStorage);
    void reload();
    return () => {
      currentScope.current = null;
      generation.current++;
      window.removeEventListener("storage", onStorage);
    };
  }, [scope, reload]);

  function retry() {
    if (changedContext || !contextMatches(scope)) {
      window.location.reload();
      return;
    }
    return reload();
  }

  const scopeIsCurrent = () => currentScope.current === scope && contextMatches(scope);
  const canWrite = () => Boolean(profile) && !loading && !busy && !changedContext
    && scopeIsCurrent() && isWriteRole(role);

  async function saveCalendarEvidence(calendarDays: number) {
    if (!canWrite()) return false;
    setBusy(true);
    setError("");
    try {
      const through = new Date(Date.now() + Math.max(30, calendarDays) * 86_400_000).toISOString();
      await api(`/venues/${encodeURIComponent(venueId)}/publication-evidence`, {
        method: "PUT",
        body: JSON.stringify({ calendar_confirmed_through: through }),
      });
      await reload();
      return true;
    } catch (err) {
      if (scopeIsCurrent()) setError(err instanceof Error ? err.message : "Не удалось сохранить календарь");
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function savePhoto(input: {
    photo_url: string;
    photo_source_url: string;
    photo_rights_status: "owned" | "licensed" | "official_permission";
  }) {
    if (!canWrite()) return false;
    setBusy(true);
    setError("");
    try {
      await api(`/venues/${encodeURIComponent(venueId)}/photos`, {
        method: "PUT",
        body: JSON.stringify({
          photo_url: input.photo_url.trim(),
          photo_source_url: input.photo_source_url.trim() || input.photo_url.trim(),
          photo_rights_status: input.photo_rights_status,
          rights_attested: true,
          sort_order: 0,
        }),
      });
      if (scopeIsCurrent()) trackClientEvent("cabinet.venue_photo_saved", { venue_id: venueId });
      await reload();
      return true;
    } catch (err) {
      if (scopeIsCurrent()) setError(err instanceof Error ? err.message : "Не удалось сохранить фото");
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function setPublicationEnabled(enabled: boolean) {
    if (!canWrite() || !profile) return false;
    setBusy(true);
    setError("");
    try {
      await api(`/venues/${encodeURIComponent(venueId)}/publication`, {
        method: "PUT",
        body: JSON.stringify({
          enabled,
          state_version: profile.publication_state_version ?? 0,
        }),
      });
      if (scopeIsCurrent()) trackClientEvent(enabled ? "cabinet.venue_publication_enabled" : "cabinet.venue_publication_disabled", {
        venue_id: venueId,
      });
      await reload();
      return true;
    } catch (err) {
      if (scopeIsCurrent()) setError(err instanceof Error ? err.message : "Не удалось изменить публикацию");
      return false;
    } finally {
      setBusy(false);
    }
  }

  return {
    profile,
    loading,
    busy,
    error: changedContext ? "Рабочее пространство изменилось. Обновите страницу." : currentRead?.error || error,
    canManage: isWriteRole(role),
    publicHref: venueId ? `/venues/${venueId}` : null,
    reload: retry,
    saveCalendarEvidence,
    savePhoto,
    setPublicationEnabled,
  };
}
