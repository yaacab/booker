"use client";

import { useEffect, useRef, useState } from "react";
import { readTariffPackage, type TariffPackageV1 } from "@/lib/tariffPackage";
import {
  confirmedTariffSnapshot, createTariffDraftCoordinator, sameTariffSnapshot, tariffSnapshotSignature,
  type TariffDraftScope, type TariffDraftSnapshot, type TariffEditorId,
} from "@/lib/tariffDraftCoordinator";
import { TariffPackageCoreEditor } from "./TariffPackageCoreEditor";
import { TariffPackageListsPanel } from "./TariffPackageListsPanel";

export type TariffDraftWriteBasis = TariffDraftScope & {
  savedSignature: string;
  snapshotSignature: string;
};
export type TariffDraftMutationReceipt =
  | { kind: "failed" }
  | { kind: "acknowledged"; refreshed?: TariffDraftSnapshot };

type Props = {
  /** Only an authoritative scoped read; do not pass optimistic saved values. */
  snapshot: TariffDraftSnapshot;
  /** Return acknowledged even when the subsequent GET fails. Never throw after acknowledgment.
   * A refreshed snapshot must be an actual current read after this mutation, not a local payload.
   */
  onSave: (value: TariffPackageV1, basis: TariffDraftWriteBasis) => Promise<TariffDraftMutationReceipt>;
  onClear: (basis: TariffDraftWriteBasis) => Promise<TariffDraftMutationReceipt>;
  /** Read only: never repeat a mutation from this callback. */
  onRefresh: (scope: TariffDraftScope) => Promise<TariffDraftSnapshot | null>;
};

export function TariffPackageDraftPanel(props: Props) {
  return <DraftPanel key={JSON.stringify([props.snapshot.role, props.snapshot.tariffKey])} {...props} />;
}

function DraftPanel({ snapshot, onSave, onClear, onRefresh }: Props) {
  const [lock] = useState(createTariffDraftCoordinator);
  const [view, setView] = useState(lock.snapshot);
  const [refreshed, setRefreshed] = useState<{ from: string; value: TariffDraftSnapshot } | null>(null);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const incomingSignature = tariffSnapshotSignature(snapshot);
  useEffect(() => {
    if (refreshed && refreshed.from !== incomingSignature) setRefreshed(null);
  }, [incomingSignature, refreshed]);
  // The callback's confirmed read is current while the caller still supplies the old props.
  // A later authoritative prop snapshot replaces it and invalidates open child drafts.
  const current = refreshed?.from === incomingSignature ? refreshed.value : snapshot;
  const currentSignature = tariffSnapshotSignature(current);
  const latest = useRef({ incoming: snapshot, incomingSignature, current, currentSignature });
  latest.current = { incoming: snapshot, incomingSignature, current, currentSignature };
  const scope = { tariffKey: snapshot.tariffKey, role: snapshot.role };
  const sync = () => { if (mounted.current) setView(lock.snapshot()); };

  function acceptRead(next: TariffDraftSnapshot | null | undefined, before: string) {
    if (!next || !confirmedTariffSnapshot(next, scope)) return false;
    // A competing caller read appeared while awaiting this GET. If it does not agree,
    // make a fresh read instead of choosing which is newer.
    if (latest.current.incomingSignature !== before && !sameTariffSnapshot(latest.current.incoming, next)) return false;
    const knownSignature = tariffSnapshotSignature(next);
    latest.current = { ...latest.current, current: next, currentSignature: knownSignature };
    setRefreshed({ from: latest.current.incomingSignature, value: next });
    return true;
  }

  async function write(editor: TariffEditorId, value: TariffPackageV1 | null): Promise<boolean> {
    const actual = latest.current;
    if (!mounted.current || currentSignature !== actual.currentSignature || !confirmedTariffSnapshot(actual.current, scope)) return false;
    if (value === null) {
      if (editor !== "core" || actual.current.state.kind !== "saved") return false;
    } else {
      const state = readTariffPackage(value, scope.role);
      if (state.kind !== "saved" || !confirmedTariffSnapshot({ ...actual.current, state }, scope)) return false;
    }
    if (!lock.beginWrite(editor)) return false;
    sync();
    const basis: TariffDraftWriteBasis = { ...scope, savedSignature: JSON.stringify(actual.current.state), snapshotSignature: actual.currentSignature };
    let receipt: TariffDraftMutationReceipt;
    try { receipt = value === null ? await onClear(basis) : await onSave(value, basis); }
    catch { receipt = { kind: "failed" }; }
    if (receipt?.kind !== "acknowledged") {
      lock.writeFailed();
      sync();
      return false;
    }
    // Acknowledgment closes the child draft. Even an unavailable refresh never
    // becomes a failed write or prompts another mutation.
    lock.acknowledged();
    if (mounted.current) {
      let confirmed = false;
      try { confirmed = acceptRead(receipt.refreshed, actual.incomingSignature); } catch { /* acknowledgment still stands */ }
      lock.refreshFinished(confirmed);
      sync();
    }
    return true;
  }

  async function retryRead() {
    if (!mounted.current || !lock.beginRefresh()) return;
    const before = latest.current.incomingSignature;
    sync();
    let next: TariffDraftSnapshot | null = null;
    try { next = await onRefresh(scope); } catch { /* keep the acknowledged state blocked */ }
    if (!mounted.current) return;
    let confirmed = false;
    try { confirmed = acceptRead(next, before); } catch { /* retry remains read-only */ }
    lock.refreshFinished(confirmed);
    sync();
  }

  const coordination = (editor: TariffEditorId) => ({
    locked: view.phase !== "ready" || view.editor !== null && view.editor !== editor,
    start: () => {
      if (!confirmedTariffSnapshot(latest.current.current, scope) || currentSignature !== latest.current.currentSignature) return false;
      const started = lock.open(editor);
      sync();
      return started;
    },
    finish: () => { lock.close(editor); sync(); },
  });

  if (view.phase === "refresh-required" || view.phase === "refreshing") {
    return <section className="card" aria-label="Черновик пакета" style={{ minWidth: 0 }}>
      <p role={view.phase === "refreshing" ? "status" : "alert"}>
        Сохранено, но актуальные сведения ещё не обновились. Повторите загрузку, чтобы продолжить редактирование.
      </p>
      <button type="button" className="secondary" disabled={view.phase === "refreshing"} onClick={() => void retryRead()}>
        {view.phase === "refreshing" ? "Загружаем черновик…" : "Повторить загрузку черновика"}
      </button>
    </section>;
  }

  return <section aria-label="Черновик пакета" style={{ display: "grid", gap: 12, minWidth: 0, gridTemplateColumns: "minmax(0, 1fr)" }}>
    {view.editor ? <p className="timeline">Завершите или отмените текущее редактирование, чтобы открыть другой раздел.</p> : null}
    <TariffPackageCoreEditor {...current} coordination={coordination("core")}
      onSave={value => write("core", value)} onClear={() => write("core", null)} />
    <TariffPackageListsPanel {...current} coordination={coordination("lists")}
      onSave={value => write("lists", value)} />
  </section>;
}
