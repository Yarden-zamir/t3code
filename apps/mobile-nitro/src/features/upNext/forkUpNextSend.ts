/**
 * Fork: a send that goes on to the next thread goes as the message leaves. The answer of the server
 * can take seconds, while the user already reads the next thread. A send that fails after that
 * shows a notice that leads back, and the text waits in the composer of its thread.
 */
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { buildPendingUserInputAnswers } from "@t3tools/client-runtime/state/pending-user-input";
import {
  atomCommandFailureMessage,
  isAtomCommandInterrupted,
} from "@t3tools/client-runtime/state/runtime";
import { userInputDraftKey } from "@t3tools/client-runtime/state/thread-requests";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { msg } from "gt-i18n";
import { useLayoutEffect } from "react";

import { m } from "../../i18n/messages.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import {
  submitUserInput,
  userInputDrafts,
  userInputDraftsAtom,
} from "../../state/threadRequests.ts";
import { environmentThreadDetails } from "../../state/threads.ts";
import { showToast } from "../../ui/uikit.ts";
import { upNext, upNextAtom } from "./forkUpNextState.ts";

/** The composers on screen, by thread. One can be covered by another. */
const composers = new Map<string, () => Promise<void>>();
/** The thread whose running send goes on. */
let onward: string | null = null;
/** The threads that a send left before the server answered. */
const left = new Set<string>();

/** The composer of a thread offers its send. Null for the composer of a new thread. */
export function useUpNextSend(threadKey: string | null, send: () => Promise<void>): void {
  useLayoutEffect(() => {
    if (threadKey === null) return;
    composers.set(threadKey, send);
    return () => {
      if (composers.get(threadKey) === send) composers.delete(threadKey);
    };
  });
}

/** Runs `sent` as the message leaves, and goes on when the send was started for that. */
export function upNextOnSent(threadKey: string, sent: () => void): () => void {
  const goOn = onward === threadKey ? upNext.goOnAfterSend(threadKey) : null;
  if (goOn === null) return sent;
  return () => {
    sent();
    goOn();
    left.add(threadKey);
  };
}

/** Tells about a send that failed. Back in its thread, the user sees the error there. */
export function upNextSendEnded(threadKey: string, failure: string | null): void {
  if (!left.delete(threadKey) || failure === null) return;
  const { snapshot } = appAtomRegistry.get(upNextAtom);
  if (snapshot?.routeKey === threadKey) return;
  const thread = snapshot?.threads.get(threadKey);
  const title = m(msg("Message not sent"));
  showToast({
    message: thread === undefined ? `${title}: ${failure}` : `${title}: ${thread.title}`,
    actionTitle: thread === undefined ? "" : m(msg("Open thread")),
    onAction: () =>
      thread && snapshot?.navigate({ environmentId: thread.environmentId, threadId: thread.id }),
    onDismiss: () => {},
  });
}

/** Sends the picked answers of the open question. False when there is nothing complete to send. */
function answerAndGoOn(threadRef: ScopedThreadRef): boolean {
  const request = appAtomRegistry.get(environmentThreadDetails.pendingRequestsAtom(threadRef))
    ?.userInputs[0];
  if (request === undefined || request.responseCapability === "not_resumable") return false;
  const { environmentId, threadId } = threadRef;
  const drafts = appAtomRegistry.get(userInputDraftsAtom);
  // An optional question could be sent empty, so only one that the user touched counts.
  if (drafts[userInputDraftKey(environmentId, threadId, request.requestId)] === undefined)
    return false;
  const answers = userInputDrafts(drafts, threadRef, request);
  if (buildPendingUserInputAnswers(request.questions, answers) === null) return false;
  const key = scopedThreadKey(threadRef);
  const goOn = upNext.goOnAfterSend(key, request.requestId);
  const sending = submitUserInput(threadRef, request);
  goOn?.();
  left.add(key);
  void sending.then((result) =>
    upNextSendEnded(
      key,
      result?._tag === "Failure" && !isAtomCommandInterrupted(result)
        ? atomCommandFailureMessage(result, m)
        : null,
    ),
  );
  return true;
}

/**
 * The one button that goes on: it sends what the user picked or typed first. A draft that was there
 * when the button opened the thread stays, until the user touches the composer.
 */
export async function sendAndGoOn(threadRef: ScopedThreadRef, hasContent: boolean): Promise<void> {
  const key = scopedThreadKey(threadRef);
  if (answerAndGoOn(threadRef)) return;
  const send = composers.get(key);
  if (!hasContent || send === undefined) return upNext.goOn({ kind: "press" });
  if (onward !== null) return;
  onward = key;
  try {
    await send();
  } finally {
    onward = null;
  }
}
