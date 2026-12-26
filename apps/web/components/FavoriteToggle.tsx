"use client";

import { useCallback, useEffect, useRef, useState, type MouseEvent } from "react";
import { useRouter } from "next/navigation";
import { api, getToken, getActiveOrg } from "@/lib/api";
import { loginHref } from "@/lib/next";
import { readFavorites } from "@/lib/favoriteReads";

export type FavoriteTargetType = "artist" | "venue";

type FavoriteItem = {
  id: string;
  target_type: FavoriteTargetType;
  target_id: string;
};

type FavoriteToggleProps = {
  targetType: FavoriteTargetType;
  targetId: string;
  /** Compact chip on catalog cards; default is secondary button for profiles. */
  compact?: boolean;
  className?: string;
  onChanged?: (favorited: boolean) => void;
};

export function FavoriteToggle({
  targetType,
  targetId,
  compact = false,
  className,
  onChanged,
}: FavoriteToggleProps) {
  const router = useRouter();
  const [ready, setReady] = useState(false);
  const [signedIn, setSignedIn] = useState(false);
  const [favoriteId, setFavoriteId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [readFailed, setReadFailed] = useState(false);
  const readAttempt = useRef(0);
  const loadedScope = useRef<string | null>(null);
  const [error, setError] = useState("");

  const refresh = useCallback(async () => {
    const token = getToken(), org = getActiveOrg();
    const attempt = ++readAttempt.current;
    loadedScope.current = null;
    setFavoriteId(null);
    setError("");
    setReadFailed(false);
    setSignedIn(Boolean(token));
    setReady(!token);
    if (!token) return;
    try {
      const items = await readFavorites();
      if (attempt !== readAttempt.current) return;
      if (getToken() !== token || getActiveOrg() !== org) throw new Error("Favorite scope changed");
      const hit = items.find(item=>item.target_type===targetType && item.target_id===targetId);
      setFavoriteId(hit?.id ?? null);
      loadedScope.current = JSON.stringify([token, org, targetType, targetId]);
    } catch {
      if (attempt !== readAttempt.current) return;
      setReadFailed(true);
      setError("Не удалось загрузить избранное. Попробуйте ещё раз.");
    } finally {
      if (attempt === readAttempt.current) setReady(true);
    }
  }, [targetId, targetType]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  async function toggle(e: MouseEvent) {
    e.preventDefault();
    e.stopPropagation();
    if (!getToken()) {
      const path =
        targetType === "artist" ? `/artists/${targetId}` : `/venues/${targetId}`;
      router.push(loginHref(path));
      return;
    }
    if (busy || !ready) return;
    if (readFailed || loadedScope.current !== JSON.stringify([getToken(), getActiveOrg(), targetType, targetId])) {
      await refresh();
      return;
    }
    setBusy(true);
    setError("");
    try {
      if (favoriteId) {
        await api(`/favorites/${favoriteId}`, { method: "DELETE" });
        setFavoriteId(null);
        onChanged?.(false);
      } else {
        const created = await api<FavoriteItem>("/favorites", {
          method: "POST",
          body: JSON.stringify({ target_type: targetType, target_id: targetId }),
        });
        setFavoriteId(created.id);
        onChanged?.(true);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Не удалось обновить избранное");
    } finally {
      setBusy(false);
    }
  }

  const active = Boolean(favoriteId);
  const label = readFailed ? "Повторить загрузку" : !signedIn ? "В избранное" : active ? "В избранном" : "В избранное";

  return (
    <span className={className} style={{ display: "inline-flex", flexDirection: "column", gap: 4 }}>
      <button
        type="button"
        className={compact ? `chip ${active ? "ok" : "wait"}` : "btn secondary"}
        onClick={(e) => void toggle(e)}
        disabled={busy || !ready}
        aria-pressed={ready && !readFailed ? active : undefined}
        aria-label={!ready ? "Загрузка избранного" : readFailed ? "Повторить загрузку избранного" : active ? "Убрать из избранного" : "Добавить в избранное"}
        style={compact ? { cursor: "pointer", border: "none" } : undefined}
      >
        {busy || !ready ? "…" : label}
      </button>
      {error ? (
        <span role="status" className="timeline" style={{ color: "var(--danger)", fontSize: 12 }}>
          {error}
        </span>
      ) : null}
    </span>
  );
}
