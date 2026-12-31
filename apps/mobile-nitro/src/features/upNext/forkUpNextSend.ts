/**
 * Fork: a send that goes on to the next thread goes as the message leaves. The answer of the server
 * can take seconds, while the user already reads the next thread. A send that fails after that
 * shows a dialog that leads back, and the text waits in the composer of its thread.
 */
import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { buildPendingUserInputAnswers } from "@t3tools/client-runtime/state/pending-user-input";
import { isAtomCommandInterrupted } from "@t3tools/client-runtime/state/runtime";
import { userInputDraftKey } from "@t3tools/client-runtime/state/thread-requests";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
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
import { sendOnward } from "../../state/forkOnward.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { readEnvironmentScope } from "../../state/server.ts";
import {
  respondingRequestsAtom,
  submitUserInput,
  userInputDrafts,
  userInputDraftsAtom,
} from "../../state/threadRequests.ts";
import { environmentThreadDetails, environmentThreadShells } from "../../state/threads.ts";
import { confirm } from "../../ui/uikit.ts";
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

/** Drafts that the user did not touch since they came into view, as they were then. */
const untouchedAtom = Atom.make<Readonly<Record<string, string>>>({}).pipe(Atom.keepAlive);

function setUntouched(key: string, content: string | null): void {
  const { [key]: _, ...rest } = appAtomRegistry.get(untouchedAtom);
  appAtomRegistry.set(untouchedAtom, content === null ? rest : { ...rest, [key]: content });
}

/**
 * Whether the button sends what is in the composer. A draft that waited in the thread when the
 * button opened it, that was read from the disk later, or that came back after a failed send stays
 * unsent until the user changes its text or its files.
 */
export function useSendsDraft(key: string): boolean {
  const text = useAtomValue(composerDraftsAtom, (drafts) => drafts[key]?.text ?? "");
  const files = useAtomValue(draftAttachmentsAtom(key));
  const untouched = useAtomValue(untouchedAtom, (all) => all[key]);
  const isReady = useAtomValue(composerDraftsReadyAtom);
  const [isPassing] = useState(
    () => !isReady || appAtomRegistry.get(upNextAtom).passingDraft === key,
  );
  const [isNoted, setIsNoted] = useState(!isPassing);
  useEffect(() => {
    if (!isPassing) return setUntouched(key, null);
    let isOpen = true;
    // The files of a draft follow its text in the same turn.
    void waitForComposerDraftsLoaded()
      .then(() => new Promise((resolve) => setTimeout(resolve, 0)))
      .then(() => {
        if (!isOpen) return;
        setUntouched(key, readContent(key));
        setIsNoted(true);
      });
    return () => {
      isOpen = false;
    };
  }, [key, isPassing]);
  const hasContent = text.trim() !== "" || files.length > 0;
  return hasContent && isNoted && untouched !== contentOf(text, files);
}

/**
 * Says that a message did not arrive. It needs nothing of the list, which can be off by now. A
 * dialog, because a toast is gone after three seconds, and nobody waits for this one.
 */
async function tellNotSent(threadRef: ScopedThreadRef, title: string | undefined): Promise<void> {
  const { environmentId, threadId } = threadRef;
  const opens = await confirm({
    title: m(msg("Message not sent")),
    message: title ?? "",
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
    failed: () => {
      if (screen === undefined || composers.get(key)?.screen !== screen)
        void tellNotSent(threadRef, title);
    },
  };
}

/** Sends the picked answers of the open question. False when there is nothing complete to send. */
function answerAndGoOn(threadRef: ScopedThreadRef): boolean {
  const { environmentId, threadId } = threadRef;
  const request = appAtomRegistry.get(environmentThreadDetails.pendingRequestsAtom(threadRef))
    ?.userInputs[0];
  // As the button of the question card.
  if (
    request === undefined ||
    request.responseCapability === "not_resumable" ||
    appAtomRegistry.get(respondingRequestsAtom)[request.requestId] === true ||
    !readEnvironmentScope(environmentId, AuthOrchestrationOperateScope)
  )
    return false;
  const drafts = appAtomRegistry.get(userInputDraftsAtom);
  // An optional question could be sent empty, so only one that the user touched counts.
  if (drafts[userInputDraftKey(environmentId, threadId, request.requestId)] === undefined)
    return false;
  const answers = userInputDrafts(drafts, threadRef, request);
  if (buildPendingUserInputAnswers(request.questions, answers) === null) return false;
  const onward = planOnward(threadRef, request.requestId);
  let hasLeft = false;
  void submitUserInput(threadRef, request, () => {
    hasLeft = true;
    onward.left();
  }).then((result) => {
    if (hasLeft && result?._tag === "Failure" && !isAtomCommandInterrupted(result)) onward.failed();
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
    failed: () => {
      hasFailed = true;
      failed();
    },
  };
  await sendOnward(key, onward, () => composer.send());
  // The text is back by now, and nobody typed it again.
  if (hasFailed) setUntouched(key, readContent(key));
}
