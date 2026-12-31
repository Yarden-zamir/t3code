/**
 * Fork: a send that goes on to the next thread goes as the message leaves. The answer of the server
 * can take seconds, while the user already reads the next thread. A send that fails after that
 * shows a dialog that leads back, and the text waits in the composer of its thread.
 */
import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { buildPendingUserInputAnswers } from "@t3tools/client-runtime/state/pending-user-input";
import { sessionDeniesScope } from "@t3tools/client-runtime/state/session";
import { userInputDraftKey } from "@t3tools/client-runtime/state/thread-requests";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import * as Atom from "effect/reactivity/Atom";
import { msg } from "gt-i18n";
import { useEffect, useLayoutEffect, useState } from "react";

import { m } from "../../i18n/messages.ts";
import { openAppLink } from "../../navigation/rootNavigation.ts";
import { draftAttachmentsAtom, readDraftAttachments } from "../../state/composerAttachments.ts";
import {
  composerDraftsAtom,
  composerDraftsReadyAtom,
  readComposerDraft,
  waitForComposerDraftsLoaded,
} from "../../state/composerDrafts.ts";
import { sendOnward, type SendProblem, sendProblem } from "../../state/forkOnward.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { environmentSession, readEnvironmentScope } from "../../state/server.ts";
import {
  respondingRequestsAtom,
  submitUserInput,
  userInputDrafts,
  userInputDraftsAtom,
} from "../../state/threadRequests.ts";
import { environmentThreadDetails, environmentThreadShells } from "../../state/threads.ts";
import { confirm } from "../../ui/uikit.ts";
import {
  answerStep,
  guardAfterChange,
  type GuardedDraft,
  guardOnOpen,
} from "./forkUpNextSend.logic.ts";
import { upNext, upNextAtom } from "./forkUpNextState.ts";

interface ScreenComposer {
  readonly send: () => Promise<void>;
  /** One screen. The same thread opened again is another one. */
  readonly screen: symbol;
}
/** The composers on screen, by thread. */
const composers = new Map<string, ScreenComposer>();

/** The composer of a thread offers its send. */
export function useUpNextSend(threadKey: string, send: () => Promise<void>): void {
  const [screen] = useState(() => Symbol());
  useLayoutEffect(() => {
    const composer = { send, screen };
    composers.set(threadKey, composer);
    return () => {
      if (composers.get(threadKey) === composer) composers.delete(threadKey);
    };
  }, [threadKey, send, screen]);
}

/** Text and files as they are in the composer now. */
const contentOf = (text: string, files: ReadonlyArray<{ readonly id: string }>) =>
  JSON.stringify([text, files.map(({ id }) => id)]);
const readContent = (key: string) =>
  contentOf(readComposerDraft(key).text, readDraftAttachments(key));

/** The drafts that the button does not send, by thread. */
const guardsAtom = Atom.make<Readonly<Record<string, GuardedDraft>>>({}).pipe(Atom.keepAlive);

function setGuard(key: string, guard: GuardedDraft | undefined): void {
  const { [key]: before, ...rest } = appAtomRegistry.get(guardsAtom);
  if (before === guard) return;
  appAtomRegistry.set(guardsAtom, guard === undefined ? rest : { ...rest, [key]: guard });
}
const readGuard = (key: string) => appAtomRegistry.get(guardsAtom)[key];

/**
 * Whether the button sends what is in the composer. A draft that waited in the thread when the
 * button opened it, that was read from the disk later, or that came back after a failed send stays
 * unsent until the user changes its text or its files. The send button of the composer sends it.
 */
export function useSendsDraft(key: string): boolean {
  const text = useAtomValue(composerDraftsAtom, (drafts) => drafts[key]?.text ?? "");
  const files = useAtomValue(draftAttachmentsAtom(key));
  const guard = useAtomValue(guardsAtom, (all) => all[key]);
  const isReady = useAtomValue(composerDraftsReadyAtom);
  const [openedByButton] = useState(
    () => !isReady || appAtomRegistry.get(upNextAtom).passingDraft === key,
  );
  const [isNoted, setIsNoted] = useState(false);
  const content = contentOf(text, files);
  useEffect(() => {
    let isOpen = true;
    const note = () => {
      if (!isOpen) return;
      setGuard(key, guardOnOpen(readGuard(key), readContent(key), openedByButton));
      setIsNoted(true);
    };
    if (!openedByButton) note();
    // The files of a draft follow its text in the same turn.
    else
      void waitForComposerDraftsLoaded()
        .then(() => new Promise((resolve) => setTimeout(resolve, 0)))
        .then(note);
    return () => {
      isOpen = false;
    };
  }, [key, openedByButton]);
  useEffect(() => {
    if (isNoted) setGuard(key, guardAfterChange(readGuard(key), content));
  }, [key, isNoted, content]);
  const hasContent = text.trim() !== "" || files.length > 0;
  return hasContent && isNoted && guard?.content !== content;
}

/** A draft that came back after a send. The button leaves it to the user. */
export const guardReturnedDraft = (key: string) =>
  setGuard(key, { content: readContent(key), cameBack: true });

export function problemText(problem: SendProblem) {
  return problem === "refused"
    ? { heading: m(msg("Message not sent")), hint: null }
    : {
        heading: m(msg("Message may not have been sent")),
        hint: m(msg("Delivery is unconfirmed. The original message may still arrive.")),
      };
}

/**
 * Says that a message did not arrive, or that nobody confirmed it. It needs nothing of the list,
 * which can be off by now. A dialog, because a toast is gone after three seconds, and nobody waits
 * for this one.
 */
export async function tellProblem(
  threadRef: ScopedThreadRef,
  title: string | undefined,
  problem: SendProblem,
): Promise<void> {
  const { environmentId, threadId } = threadRef;
  const { heading, hint } = problemText(problem);
  const opens = await confirm({
    title: heading,
    message: [title, hint].filter(Boolean).join("\n\n"),
    confirmText: m(msg("Open thread")),
  });
  if (opens) openAppLink({ kind: "thread", environmentId, threadId });
}

/** What a send needs to go on, taken as it starts. */
function planOnward(threadRef: ScopedThreadRef, answers: string | null) {
  const key = scopedThreadKey(threadRef);
  const goOn = upNext.goOnAfterSend(key, answers);
  const title = appAtomRegistry.get(environmentThreadShells.threadShellAtom(threadRef))?.title;
  const screen = composers.get(key)?.screen;
  return {
    left: () => goOn?.(),
    // The composer that sent it shows the error itself while it is there.
    failed: (problem: SendProblem) => {
      if (screen === undefined || composers.get(key)?.screen !== screen)
        void tellProblem(threadRef, title, problem);
    },
  };
}

/** The picks of a question whose answer failed after it left, as they were then. */
const failedPicks = new WeakSet<object>();

function readPermission(environmentId: EnvironmentId) {
  if (readEnvironmentScope(environmentId, AuthOrchestrationOperateScope)) return "granted";
  const session = appAtomRegistry.get(environmentSession.sessionStateAtom(environmentId));
  return sessionDeniesScope(session, AuthOrchestrationOperateScope) ? "denied" : "unknown";
}

/** Sends the picked answers of the open question. False when the button may pass the question. */
function answerAndGoOn(threadRef: ScopedThreadRef): boolean {
  const { environmentId, threadId } = threadRef;
  const request = appAtomRegistry.get(environmentThreadDetails.pendingRequestsAtom(threadRef))
    ?.userInputs[0];
  if (request === undefined) return false;
  const drafts = appAtomRegistry.get(userInputDraftsAtom);
  // An optional question could be sent empty, so only one that the user touched counts.
  const picks = drafts[userInputDraftKey(environmentId, threadId, request.requestId)];
  const answers = userInputDrafts(drafts, threadRef, request);
  const step = answerStep({
    canResume: request.responseCapability !== "not_resumable",
    isTouched: picks !== undefined && !failedPicks.has(picks),
    isComplete: buildPendingUserInputAnswers(request.questions, answers) !== null,
    isResponding: appAtomRegistry.get(respondingRequestsAtom)[request.requestId] === true,
    permission: readPermission(environmentId),
  });
  if (step !== "send") return step === "stay";
  const onward = planOnward(threadRef, request.requestId);
  let hasLeft = false;
  void submitUserInput(threadRef, request, () => {
    hasLeft = true;
    onward.left();
  }).then((result) => {
    const problem = hasLeft ? sendProblem(result) : null;
    if (problem === null) return;
    if (picks !== undefined) failedPicks.add(picks);
    onward.failed(problem);
  });
  return true;
}

/** The one button that goes on: it sends what the user picked or typed first. */
export async function sendAndGoOn(threadRef: ScopedThreadRef, sendsDraft: boolean): Promise<void> {
  const key = scopedThreadKey(threadRef);
  if (answerAndGoOn(threadRef)) return;
  const composer = composers.get(key);
  if (!sendsDraft || composer === undefined) return upNext.goOn({ kind: "press" });
  const { left, failed } = planOnward(threadRef, null);
  let hasFailed = false;
  const onward = {
    left,
    failed: (problem: SendProblem) => {
      hasFailed = true;
      failed(problem);
    },
  };
  await sendOnward(key, onward, () => composer.send());
  // The text is back by now, and nobody typed it again.
  if (hasFailed) guardReturnedDraft(key);
}
