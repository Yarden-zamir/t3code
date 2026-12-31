import { isAsActionLeft } from "@t3tools/client-runtime/fork/undoStands";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import * as ThreadUndo from "@t3tools/client-runtime/state/thread-undo";
import { msg } from "gt-i18n";

import { m } from "../../i18n/messages.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { environmentThreadShells } from "../../state/threads.ts";
import { showToast } from "../../ui/uikit.ts";

const NOTICE_MS = 4_000;
const wakeTimes = new WeakMap<ThreadUndo.ThreadUndoPlan, string>();

/** The plan to undo a snooze, which also knows the wake time that the snooze sets. */
export function snoozeUndoPlan(thread: EnvironmentThreadShell, snoozedUntil: string) {
  const plan = ThreadUndo.planThreadUndo("snooze", thread);
  wakeTimes.set(plan, snoozedUntil);
  return plan;
}

/** Fork: false, with a notice, when another device decided something newer about the thread. */
export function undoStands(
  action: Parameters<typeof isAsActionLeft>[0]["kind"],
  /** As the action found it. */
  thread: EnvironmentThreadShell,
  plan: ThreadUndo.ThreadUndoPlan,
): boolean {
  const live = appAtomRegistry
    .get(environmentThreadShells.threadShellsAtom)
    .find((row) => row.id === thread.id && row.environmentId === thread.environmentId);
  // The list leaves out older settled threads, so a missing one says nothing.
  const until = wakeTimes.get(plan);
  const done = action === "Snoozed" ? { kind: action, until: until ?? "" } : { kind: action };
  if (live === undefined || isAsActionLeft(done, thread, live, Date.now())) return true;
  const hide = showToast({
    message: m(msg("The thread changed meanwhile, so Undo left it alone.")),
    actionTitle: "",
    inSidebar: true,
    onAction: () => {},
    onDismiss: () => {},
  });
  setTimeout(hide, NOTICE_MS);
  return false;
}
