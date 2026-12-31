/**
 * Fork: whether a thread is still as an action left it, so that Undo replaces nothing newer. A
 * second device can change the thread while the notice shows.
 */
import type { EnvironmentThreadShell } from "../state/models.ts";

type UndoThread = Pick<
  EnvironmentThreadShell,
  "archivedAt" | "pinnedAt" | "settledOverride" | "snoozedUntil"
>;

/** The actions that offer Undo. Un-settle, wake and pin have none. */
type UndoAction =
  | { readonly kind: "Settled" | "Unpinned" }
  /** `until` is the wake time that this snooze set. */
  | { readonly kind: "Snoozed"; readonly until: string };

interface Decisions {
  readonly isArchived: boolean;
  readonly isPinned: boolean;
  readonly isSettled: boolean;
  /** Epoch milliseconds. Null when awake: a server drops a wake time that has passed. */
  readonly wakesAt: number | null;
}

function decisionsOf(thread: UndoThread, now: number): Decisions {
  const wakesAt = Date.parse(thread.snoozedUntil ?? "");
  return {
    isArchived: thread.archivedAt !== null,
    isPinned: thread.pinnedAt != null,
    isSettled: thread.settledOverride === "settled",
    wakesAt: wakesAt > now ? wakesAt : null,
  };
}

/** What the action makes of a thread, as `threadShellUpdates`: all else stays as it was. */
function decisionsAfter(action: UndoAction, before: Decisions, now: number): Decisions {
  switch (action.kind) {
    case "Settled":
      return { ...before, isSettled: true, isPinned: false, wakesAt: null };
    case "Snoozed": {
      const wakesAt = Date.parse(action.until);
      return { ...before, wakesAt: wakesAt > now ? wakesAt : null };
    }
    case "Unpinned":
      return { ...before, isPinned: false };
  }
}

/** `before` is the thread as the action found it. */
export function isAsActionLeft(
  action: UndoAction,
  before: UndoThread,
  live: UndoThread,
  now: number,
): boolean {
  const expected = decisionsAfter(action, decisionsOf(before, now), now);
  const found = decisionsOf(live, now);
  return (
    found.isArchived === expected.isArchived &&
    found.isPinned === expected.isPinned &&
    found.isSettled === expected.isSettled &&
    found.wakesAt === expected.wakesAt
  );
}
