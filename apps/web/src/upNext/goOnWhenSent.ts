/**
 * Fork: a send that goes on to the next thread goes as the message leaves. The answer of the server
 * can take seconds, while the user looks at a thread they are done with.
 */
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { getMessages, msg } from "gt-react";

import { toastManager } from "../components/ui/toast";
import { countUpNextSubmits, goOnAfterSend, readUpNext } from "./upNextStore";

/** The threads that the user left before the server took the message. */
const left = new Set<string>();

/** Goes on from a new thread whose first message is about to leave. Its send has no `goOn`. */
let fromDraft: { readonly submit: number; readonly goOn: (() => void) | null } | null = null;
export function goOnAfterFirstMessage(send: () => unknown): unknown {
  const draftId = readUpNext()?.routeKey;
  fromDraft =
    draftId == null ? null : { submit: countUpNextSubmits(), goOn: goOnAfterSend(draftId) };
  return send();
}

/** What runs once the message leaves. `goOn` is null for a send that stays. */
export const goOnWhenSent =
  (threadKey: string, isInView: () => boolean, goOn: (() => void) | null, sent?: () => void) =>
  () => {
    sent?.();
    // After a send that was refused, the next one is a send of its own.
    const goesOn = goOn ?? (fromDraft?.submit === countUpNextSubmits() ? fromDraft.goOn : null);
    fromDraft = null;
    if (goesOn === null || !isInView()) return;
    left.add(threadKey);
    goesOn();
  };

/** A send that fails shows its error in its thread, which the user can have left by then. */
export function tellFailedSend(threadRef: ScopedThreadRef, error: string | null): void {
  const key = scopedThreadKey(threadRef);
  const wasLeft = left.delete(key);
  if (error === null || !wasLeft) return;
  const upNext = readUpNext();
  if (upNext?.routeKey === key) return;
  const title = upNext?.threads.get(key)?.title;
  void getMessages().then((m) =>
    toastManager.add({
      type: "error",
      title: m(msg("Message not sent")),
      description: title === undefined ? error : `${title}: ${error}`,
      timeout: 0,
      ...(upNext !== null && {
        actionProps: {
          children: m(msg("Open thread")),
          onClick: () => upNext.navigate(threadRef),
        },
      }),
    }),
  );
}
