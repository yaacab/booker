import type { TariffPackageRead, TariffPackageRole } from "./tariffPackage";
import { createTariffCoreDraft } from "./tariffPackageCoreDraft";

export type TariffDraftScope = { tariffKey: string; role: TariffPackageRole };
export type TariffDraftSnapshot = TariffDraftScope & {
  state: TariffPackageRead;
  confirmedHalls?: readonly { id: string; name: string; capacity?: number }[];
};
export type TariffEditorId = "core" | "lists";
export type TariffEditorCoordination = { locked: boolean; start: () => boolean; finish: () => void };

export function tariffSnapshotSignature(snapshot: TariffDraftSnapshot): string {
  return JSON.stringify([snapshot.tariffKey, snapshot.role, snapshot.state, snapshot.confirmedHalls]);
}
export function sameTariffSnapshot(a: TariffDraftSnapshot, b: TariffDraftSnapshot): boolean {
  return tariffSnapshotSignature(a) === tariffSnapshotSignature(b);
}

/** An actual scoped read is usable only when its package and any linked hall are known. */
export function confirmedTariffSnapshot(snapshot: TariffDraftSnapshot | null | undefined, scope: TariffDraftScope): boolean {
  if (!snapshot || snapshot.tariffKey !== scope.tariffKey || snapshot.role !== scope.role) return false;
  try {
    const ids = snapshot.confirmedHalls === undefined ? undefined : new Set(snapshot.confirmedHalls.map(hall => hall.id));
    return createTariffCoreDraft(snapshot.state, snapshot.role, ids) !== null;
  } catch { return false; }
}

type Phase = "ready" | "writing" | "refresh-required" | "refreshing";
type LockSnapshot = { editor: TariffEditorId | null; phase: Phase };

/** Synchronous lock; React rendering never acts as the only duplicate-write guard. */
export function createTariffDraftCoordinator() {
  let editor: TariffEditorId | null = null;
  let phase: Phase = "ready";
  return {
    snapshot: (): LockSnapshot => ({ editor, phase }),
    open(next: TariffEditorId) {
      if (editor !== null || phase !== "ready") return false;
      editor = next;
      return true;
    },
    close(current: TariffEditorId) {
      if (editor !== current || phase === "writing") return false;
      editor = null;
      return true;
    },
    beginWrite(current: TariffEditorId) {
      if (editor !== current || phase !== "ready") return false;
      phase = "writing";
      return true;
    },
    writeFailed() { if (phase === "writing") phase = "ready"; },
    acknowledged() { if (phase === "writing") phase = "refresh-required"; },
    beginRefresh() {
      if (phase !== "refresh-required") return false;
      phase = "refreshing";
      return true;
    },
    refreshFinished(confirmed: boolean) {
      if (phase === "refresh-required" || phase === "refreshing") phase = confirmed ? "ready" : "refresh-required";
    },
  };
}
