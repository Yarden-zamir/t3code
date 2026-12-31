import { toServerClock } from "@t3tools/client-runtime/clock";
import type { ScrollTargetVisit } from "@t3tools/client-runtime/fork/scrollTargets";
import { parseThreadKey, threadKey } from "@t3tools/client-runtime/state/entities";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { latestResultCompletedAt } from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";
import * as Atom from "effect/reactivity/Atom";
import { useLayoutEffect } from "react";

import { getDocumentActivity, subscribeDocumentActivity } from "../../lib/documentActivity";
import { useOwnerWindow } from "../../lib/ownerWindow";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { environmentThreadShells } from "../../state/threads";

/**
 * Fork: how far each open thread was read when its current visit began, for "First unread message".
 * In memory only. `ThreadVisitWatermark` moves `lastVisitedAt` right after the thread opens.
 */
export const forkUnreadVisitAtom = Atom.family((key: string) =>
  Atom.make<ScrollTargetVisit | null>(null).pipe(
    Atom.keepAlive,
    Atom.withLabel(`fork-unread-visit:${key}`),
  ),
);

/**
 * Reads the mark as the thread opens, and again when the user comes back to a window that got
 * something meanwhile. The visit reaches the mark only through the server, so both reads are early.
 */
export function useForkUnreadVisit(threadRef: ScopedThreadRef) {
  const view = useOwnerWindow();
  const key = threadKey(threadRef);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- copies the read mark before the visit tracker moves it, and follows the window's focus
  useLayoutEffect(() => {
    const ref = parseThreadKey(key);
    const shellAtom = environmentThreadShells.threadShellAtom(ref);
    const visitAtom = forkUnreadVisitAtom(key);
    const isViewed = () => {
      const activity = getDocumentActivity(view);
      return activity.visible && activity.focused;
    };
    /** False until the thread list arrived. */
    const begin = () => {
      const shell = appAtomRegistry.get(shellAtom);
      if (shell === null) return false;
      const resultAt = shell.source ? latestResultCompletedAt(shell.source) : null;
      appAtomRegistry.set(
        visitAtom,
        shell.lastVisitedAt
          ? {
              readUntil: shell.lastVisitedAt,
              openedAt: new Date(toServerClock(ref.environmentId, Date.now())).toISOString(),
              resultAt: resultAt === null ? null : DateTime.formatIso(resultAt),
            }
          : null,
      );
      return true;
    };
    let stopWaiting = () => {};
    if (!begin()) {
      stopWaiting = appAtomRegistry.subscribe(shellAtom, () => {
        if (begin()) stopWaiting();
      });
    }
    let viewed = isViewed();
    // Null until the window was seen: a thread that opened behind another window begins later.
    let leftAt: string | null = null;
    const stopActivity = subscribeDocumentActivity(() => {
      const now = isViewed();
      if (now === viewed) return;
      viewed = now;
      const updatedAt = appAtomRegistry.get(shellAtom)?.updatedAt ?? null;
      if (!now) leftAt = updatedAt;
      else if (updatedAt !== leftAt) begin();
    }, view);
    return () => {
      stopWaiting();
      stopActivity();
      appAtomRegistry.set(visitAtom, null);
    };
  }, [key, view]);
}
