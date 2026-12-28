"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { getToken, trackClientEvent } from "@/lib/api";
import { moscowToday } from "@/lib/format";
import { loginHref } from "@/lib/next";
import {
  budgetHintFromSelection,
  bumpDraftVersion,
  clearSubmitIdempotency,
  EVENT_STUDIO_DRAFT_STORAGE_KEY,
  getOrCreateSubmitIdempotencyKey,
  hasPendingCreate,
  pendingCreateDraft,
  isDraftVersionConflict,
  loadCatalog,
  legacySubmissionNeedsReview,
  prepareOrdinaryDraftSession,
  loadStoredDraft,
  mapCatalogTalent,
  mapCatalogVenue,
  peekSubmitOutcome,
  saveStoredDraft,
  submitEventStudioDraft,
} from "./adapter";
import LegacySubmissionReview from "./LegacySubmissionReview";
import FlexibleEventV5 from "./FlexibleEventV5";
import M04Puzzle, { type M04Submitted } from "./M04Puzzle";
import type { EventStudioDraft, SaveStatus, TalentItem, VenueItem } from "./types";
import { EMPTY_DRAFT } from "./types";

const AUTOSAVE_MS = 750;
const CATALOG_DEBOUNCE_MS = 400;

export default function EventStudioShell() {
  const router = useRouter();
  const [draft, setDraft] = useState<EventStudioDraft>(EMPTY_DRAFT);
  const [hydrated, setHydrated] = useState(false);
  const [legacyReview, setLegacyReview] = useState(false);
  const [talents, setTalents] = useState<TalentItem[]>([]);
  const [venues, setVenues] = useState<VenueItem[]>([]);
  const [loadingTalents, setLoadingTalents] = useState(false);
  const [talentsError, setTalentsError] = useState<string | null>(null);
  const [saveStatus, setSaveStatus] = useState<SaveStatus>("saved");
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [online, setOnline] = useState(true);
  const [partialEventId, setPartialEventId] = useState<string | null>(null);
  const [submitted, setSubmitted] = useState<M04Submitted>(null);
  const [useV5, setUseV5] = useState(false);
  const idempotencyRef = useRef("");
  const catalogAbortRef = useRef<AbortController | null>(null);
  const submitLockRef = useRef(false);
  const completedRef = useRef(false);

  useEffect(() => {
    if (!prepareOrdinaryDraftSession()) { setLegacyReview(true); return; }
    const stored = loadStoredDraft();
    const pendingDraft = pendingCreateDraft();
    const cached = peekSubmitOutcome(getOrCreateSubmitIdempotencyKey());
    if (stored) {
      setDraft(stored.draft);
    } else if (cached?.completion === "complete" || (!hasPendingCreate() && cached?.completion !== "unconfirmed")) {
      // Only a confirmed completion or a genuinely fresh session may release the previous key.
      clearSubmitIdempotency();
    } else if (pendingDraft) {
      setDraft(pendingDraft);
    }
    idempotencyRef.current = getOrCreateSubmitIdempotencyKey();
    if (cached?.completion === "unconfirmed") setPartialEventId(cached.eventId);
    setUseV5(new URLSearchParams(window.location.search).get("m04") === "0");
    setHydrated(true);
    trackClientEvent("event.studio.started");
  }, []);

  useEffect(() => {
    const sync = () => setOnline(navigator.onLine);
    sync();
    window.addEventListener("online", sync);
    window.addEventListener("offline", sync);
    return () => {
      window.removeEventListener("online", sync);
      window.removeEventListener("offline", sync);
    };
  }, []);

  useEffect(() => {
    if (!hydrated || legacyReview || partialEventId || completedRef.current) return;
    setSaveStatus(online ? "saving" : "offline");
    const timer = window.setTimeout(() => {
      if (completedRef.current || legacySubmissionNeedsReview()) return;
      try {
        saveStoredDraft(draft);
        setSaveStatus(online ? "saved" : "offline");
      } catch {
        setSaveStatus("error");
      }
    }, AUTOSAVE_MS);
    return () => window.clearTimeout(timer);
  }, [draft, hydrated, online, partialEventId, legacyReview]);

  useEffect(() => {
    if (!hydrated || legacyReview || partialEventId || completedRef.current) return;
    const onStorage = (ev: StorageEvent) => {
      if (completedRef.current || legacySubmissionNeedsReview() || ev.storageArea !== localStorage || ev.key !== EVENT_STUDIO_DRAFT_STORAGE_KEY) return;
      const incoming = loadStoredDraft();
      if (!incoming) return;
      if (isDraftVersionConflict(draft, incoming.draft)) {
        // The stale tab has already overwritten shared storage; keep the newer local draft durable.
        try {
          saveStoredDraft(draft);
          setSaveStatus(online ? "saved" : "offline");
        } catch {
          setSaveStatus("error");
        }
        return;
      }
      setDraft((local) => {
        if ((incoming.draft.version || 0) > (local.version || 0)) {
          setSaveStatus("conflict");
          return incoming.draft;
        }
        return local;
      });
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [hydrated, draft, online, partialEventId, legacyReview]);

  const reloadCatalog = useCallback(async () => {
    catalogAbortRef.current?.abort();
    const controller = new AbortController();
    catalogAbortRef.current = controller;
    setLoadingTalents(true);
    setTalentsError(null);
    try {
      const data = await loadCatalog(draft.city || "Москва", draft.date, undefined, controller.signal);
      if (catalogAbortRef.current !== controller) return;
      setTalents(data.items.map((item) => mapCatalogTalent(item, draft.date)));
      setVenues(data.venues.map(mapCatalogVenue));
    } catch (err) {
      if (catalogAbortRef.current !== controller) return;
      setTalentsError(err instanceof Error ? err.message : "Каталог недоступен");
      setTalents([]);
      setVenues([]);
    } finally {
      if (catalogAbortRef.current === controller) setLoadingTalents(false);
    }
  }, [draft.city, draft.date]);

  // Город набирается вручную — не дёргаем /catalog/search на каждый символ.
  useEffect(() => {
    if (!hydrated || partialEventId) return;
    const timer = window.setTimeout(() => void reloadCatalog(), CATALOG_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [hydrated, reloadCatalog, partialEventId]);

  const budgetHint = useMemo(() => budgetHintFromSelection(talents, venues, draft), [talents, venues, draft]);

  async function handleContinue() {
    if (submitLockRef.current || partialEventId || completedRef.current) return;
    if (!prepareOrdinaryDraftSession()) { setLegacyReview(true); return; }
    try { saveStoredDraft(draft); } catch { setSubmitError("Не удалось сохранить черновик. Проверьте доступ к хранилищу браузера."); return; }
    if (!getToken()) {
      router.push(loginHref("/events/new?event_studio_map_v1=1"));
      return;
    }
    if (!draft.title.trim()) {
      setSubmitError("Укажите название события.");
      return;
    }
    if (draft.date && draft.date.slice(0, 10) < moscowToday()) {
      setSubmitError("Выберите текущую или будущую дату.");
      return;
    }
    submitLockRef.current = true;
    setSubmitting(true);
    setSubmitError(null);
    try {
      if (!idempotencyRef.current) {
        idempotencyRef.current = getOrCreateSubmitIdempotencyKey();
      }
      const { eventId, reused, completion } = await submitEventStudioDraft(draft, talents, idempotencyRef.current);
      if (completion === "unconfirmed") {
        setPartialEventId(eventId);
        return;
      }
      // A completed submission has closed this draft; a still-mounted screen may have queued saves.
      completedRef.current = true;
      if (!useV5) {
        // M04: the finale plays only after the server confirmed; the user then opens the event or goes home.
        setSubmitted({ eventId, reused });
        return;
      }
      if (reused) {
        setSubmitError("Заявка уже отправлена — открываем событие.");
      }
      router.push(`/events/${eventId}`);
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : "Не удалось отправить");
    } finally {
      submitLockRef.current = false;
      setSubmitting(false);
    }
  }

  if (legacyReview) return <LegacySubmissionReview />;

  if (!hydrated) {
    return (
      <main className="event-studio-shell">
        <div className="studio-loading-panel" aria-busy="true">
          <p className="studio-eyebrow">Конструктор события</p>
          <h1 className="event-studio-loading-title">Загружаем ваши планы</h1>
          <div className="skeleton" style={{ minHeight: 240 }} />
        </div>
      </main>
    );
  }

  if (partialEventId) {
    return (
      <main className="event-studio-shell">
        <div className="studio-loading-panel">
          <p className="studio-eyebrow">Конструктор события</p>
          <h1 className="event-studio-loading-title">{draft.title || "Событие создано"}</h1>
          {draft.date ? <p>{draft.date} · {draft.city}</p> : null}
          <p role="alert">Событие создано. Не удалось подтвердить отправку всех запросов. Откройте событие и проверьте заявки.</p>
          <Link className="btn" prefetch={false} href={`/events/${encodeURIComponent(partialEventId)}`}>Открыть событие</Link>{" "}
          <Link className="btn secondary" href="/">На главную</Link>
        </div>
      </main>
    );
  }

  const studioProps = {
      draft,
      onDraftChange: (next: EventStudioDraft) =>
        setDraft((prev) => bumpDraftVersion({ ...next, version: prev.version || 1 })),
      talents,
      venues,
      budgetHint,
      loadingTalents,
      talentsError,
      saveStatus,
      onRetrySave: () => {
        if (completedRef.current || legacySubmissionNeedsReview()) return;
        try {
          saveStoredDraft(draft);
          setSaveStatus(online ? "saved" : "offline");
        } catch {
          setSaveStatus("error");
        }
      },
      onReloadCatalog: () => void reloadCatalog(),
      onContinue: () => void handleContinue(),
      submitting,
      submitError,
      legacyLink: <Link href="/events/new?event_studio_map_v1=0">Классический мастер</Link>,
  };
  if (!useV5) {
    return (
      <M04Puzzle
        {...studioProps}
        submitted={submitted}
        onGoEvent={() => submitted && router.push(`/events/${submitted.eventId}`)}
        onGoHome={() => router.push("/")}
      />
    );
  }

  return (
    <FlexibleEventV5
      draft={draft}
      onDraftChange={(next) =>
        setDraft((prev) => bumpDraftVersion({ ...next, version: prev.version || 1 }))
      }
      talents={talents}
      venues={venues}
      budgetHint={budgetHint}
      loadingTalents={loadingTalents}
      talentsError={talentsError}
      saveStatus={saveStatus}
      onRetrySave={() => {
        if (completedRef.current || legacySubmissionNeedsReview()) return;
        try {
          saveStoredDraft(draft);
          setSaveStatus(online ? "saved" : "offline");
        } catch {
          setSaveStatus("error");
        }
      }}
      onReloadCatalog={() => void reloadCatalog()}
      onContinue={() => void handleContinue()}
      submitting={submitting}
      submitError={submitError}
      legacyLink={<Link href="/events/new">Классический мастер</Link>}
    />
  );
}
