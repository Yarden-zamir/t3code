import type { ScrollTargetVisit } from "@t3tools/client-runtime/fork/scrollTargets";
import { parseThreadKey, threadKey } from "@t3tools/client-runtime/state/entities";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import * as Atom from "effect/reactivity/Atom";
import { useLayoutEffect } from "react";

import { getDocumentActivity, subscribeDocumentActivity } from "../../lib/documentActivity";
import { useOwnerWindow } from "../../lib/ownerWindow";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { readForkThreadVisit, showForkThread } from "../../state/forkThreadOpenings";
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
 * something meanwhile. `forkThreadOpenings` has the value from before the visit of a palette pick.
 */
export function useForkUnreadVisit(threadRef: ScopedThreadRef) {
  const view = useOwnerWindow();
  const key = threadKey(threadRef);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- copies the read mark before the visit tracker moves it, and follows the window's focus
  useLayoutEffect(() => {
    const shellAtom = environmentThreadShells.threadShellAtom(parseThreadKey(key));
    const visitAtom = forkUnreadVisitAtom(key);
    const isViewed = () => {
      const activity = getDocumentActivity(view);
      return activity.visible && activity.focused;
    };
    const begin = (visit = readForkThreadVisit(key)) => {
      if (visit !== undefined) appAtomRegistry.set(visitAtom, visit);
      return visit !== undefined;
    };
    const opening = showForkThread(key);
    let stopWaiting = () => {};
    if (!begin(opening.value)) {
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
      opening.hide();
      stopWaiting();
      stopActivity();
      appAtomRegistry.set(visitAtom, null);
    };
  }, [key, view]);
}
