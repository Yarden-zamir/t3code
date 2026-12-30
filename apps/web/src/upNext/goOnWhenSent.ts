/**
 * Fork: a send that goes on to the next thread goes as the message leaves. The answer of the server
 * can take seconds, while the user looks at a thread they are done with. Each send carries its own
 * way on, so that no other send can take it.
 */
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import type { RuntimeRequestId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import { getMessages, msg } from "gt-react";

import { toastManager } from "../components/ui/toast";
import type { ComposerSubmissionIntent } from "../composer-logic";
import { composerDraftHasUserContent, useComposerDraftStore } from "../composerDraftStore";
import { goOn, goOnAfterSend, readUpNext } from "./upNextStore";

const goesOn = (intent: ComposerSubmissionIntent | undefined) =>
  intent === "next" || intent === "nextUnread";

/** Runs as the message leaves. `left` says that the user went on, so a failure needs a notice. */
interface OnSent {
  (): void;
  left: boolean;
}

/**
 * `goOn` is the way on from an existing thread. A new thread has none, because its draft becomes a
 * thread with the send. While Up next is off, the caller goes on after the answer, as before.
 */
export function leave(
  intent: ComposerSubmissionIntent,
  isInView: () => boolean,
  goOn: (() => void) | null,
  sent: () => void,
): OnSent {
  const upNext = readUpNext();
  const draftId = typeof upNext?.route === "string" ? upNext.routeKey : null;
  const isFirstMessage = goOn === null && intent === "next" && draftId !== null;
  const way = isFirstMessage ? goOnAfterSend(draftId) : goOn;
  const onSent: OnSent = Object.assign(
    () => {
      sent();
      if (upNext === null || way === null || !isInView()) return;
      way();
      // A first message that fails has a notice of its own, which opens the draft.
      onSent.left = !isFirstMessage;
    },
    { left: false },
  );
  return onSent;
}

function tellNotSent(threadRef: ScopedThreadRef, error: unknown): void {
  const upNext = readUpNext();
  const key = scopedThreadKey(threadRef);
  // Back in the thread, the user sees its own error.
  if (upNext?.routeKey === key) return;
  const title = upNext?.threads.get(key)?.title;
  void getMessages().then((m) => {
    const reason = thrownErrorMessage(error, m) ?? m(msg("Failed to send message."));
    toastManager.add({
      type: "error",
      title: m(msg("Message not sent")),
      description: title === undefined ? reason : `${title}: ${reason}`,
      timeout: 0,
      ...(upNext !== null && {
        actionProps: { children: m(msg("Open thread")), onClick: () => upNext.navigate(threadRef) },
      }),
    });
  });
}

/** Tells the user about a message that failed after they left its thread. */
export const tellIfLeft = <A, E, R>(
  target: {
    readonly environmentId: ScopedThreadRef["environmentId"];
    readonly input: { readonly threadId: ThreadId; readonly onSent?: () => void };
  },
  send: Effect.Effect<A, E, R>,
): Effect.Effect<A, E, R> =>
  send.pipe(
    Effect.tapCause((cause) =>
      Effect.sync(() => {
        const { environmentId, input } = target;
        const threadRef = { environmentId, threadId: input.threadId };
        const left = (input.onSent as Partial<OnSent> | undefined)?.left === true;
        if (!left || Cause.hasInterruptsOnly(cause)) return;
        // The composer tells about it itself when it cannot put the text back over a newer draft.
        const draft = useComposerDraftStore.getState().getComposerDraft(threadRef);
        if (!composerDraftHasUserContent(draft)) tellNotSent(threadRef, Cause.squash(cause));
      }),
    ),
  );

interface Answer {
  goOn: (() => void) | null;
  isSent: boolean;
  left: boolean;
}
/** The answers on their way. A picked option sends one by itself, and the key to go on can follow. */
const answers = new Map<string, Answer>();
const answerKey = (threadRef: ScopedThreadRef, requestId: RuntimeRequestId) =>
  `${scopedThreadKey(threadRef)}:${requestId}`;

function goOnWith(answer: Answer): void {
  if (!answer.isSent || answer.goOn === null) return;
  answer.goOn();
  answer.left = true;
}

export const isAnswerUnderway = (threadRef: ScopedThreadRef, requestId: RuntimeRequestId) =>
  answers.has(answerKey(threadRef, requestId));

/** Goes on once the answer to this request leaves, if one is on its way. */
export function goOnWithAnswer(threadRef: ScopedThreadRef, requestId: RuntimeRequestId): void {
  const answer = answers.get(answerKey(threadRef, requestId));
  if (answer === undefined) return;
  // It left and the view stayed, for example at the border of a tab, which another press confirms.
  // A side chat or a popped-out thread never moves the main window.
  if (answer.isSent && answer.goOn !== null) {
    if (readUpNext()?.routeKey === scopedThreadKey(threadRef)) goOn({ kind: "press" });
    return;
  }
  answer.goOn = goOnAfterSend(scopedThreadKey(threadRef), requestId);
  goOnWith(answer);
}

export function answerOnward(
  threadRef: ScopedThreadRef,
  requestId: RuntimeRequestId,
  intent: ComposerSubmissionIntent | undefined,
) {
  const key = answerKey(threadRef, requestId);
  const underway = answers.get(key);
  const answer = underway ?? { goOn: null, isSent: false, left: false };
  answers.set(key, answer);
  if (goesOn(intent)) goOnWithAnswer(threadRef, requestId);
  return {
    /** The thread can have been closed and opened again since, so the view does not know. */
    isUnderway: underway !== undefined,
    sent: () => {
      answer.isSent = true;
      goOnWith(answer);
    },
    failed: (error: unknown) => {
      if (answer.left) tellNotSent(threadRef, error);
    },
    end: () => void answers.delete(key),
  };
}
