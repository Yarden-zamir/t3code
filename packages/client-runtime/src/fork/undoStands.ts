/**
 * Fork: whether a thread is still as an action left it, so that Undo replaces nothing newer. A
 * second device can change the thread while the notice shows.
 */
import type { EnvironmentThreadShell } from "../state/models.ts";

type UndoThread = Pick<
  EnvironmentThreadShell,
  "archivedAt" | "pinnedAt" | "settledOverride" | "snoozedUntil"
>;

export function isAsActionLeft(
  action: "Settled" | "Snoozed" | "Unpinned",
  thread: UndoThread,
  /** The wake time that the snooze set. */
  snoozedUntil?: string,
): boolean {
  if (thread.archivedAt !== null) return false;
  const isSettled = thread.settledOverride === "settled";
  switch (action) {
    case "Settled":
      return isSettled && thread.snoozedUntil === null && thread.pinnedAt == null;
    case "Snoozed":
      return !isSettled && Date.parse(thread.snoozedUntil ?? "") === Date.parse(snoozedUntil ?? "");
    case "Unpinned":
      return !isSettled && thread.pinnedAt == null;
  }
}
