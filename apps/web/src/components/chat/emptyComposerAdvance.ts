import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { invocableSkills, pinnedSkillPrompt } from "@t3tools/client-runtime/fork/pinnedSkills";
import { resolveComposerDispatchMode } from "@t3tools/client-runtime/state/composer-dispatch";
import { userInputDraftKey } from "@t3tools/client-runtime/state/thread-requests";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { skillNameFromCommand } from "@t3tools/contracts/forkKeybindings";
import type { KeybindingCommand } from "@t3tools/contracts/keybindings";
import type { ServerProviderSkill } from "@t3tools/contracts/server";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { getMessages, type Msg, msg } from "gt-react";
import * as Option from "effect/Option";

import { planAdvanceToNextThread } from "../../advanceToNextThread";
import {
  advanceUpNextAfterSend,
  alternateSendGoesOn,
  goOnAfterAnswer,
  isNextKey,
  pressUpNext,
  readUpNext,
} from "../../upNext/upNextStore";
import {
  type ComposerSubmissionIntent,
  composerSubmissionIntentForCommand,
} from "../../composer-logic";
import {
  composerDraftHasUserContent,
  queuedRunEditDraftId,
  useComposerDraftStore,
} from "../../composerDraftStore";
import type { MessageResolver } from "../../i18n/messages";
import type { ShortcutMatchContext } from "../../keybindings";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { questionAttachmentDraftId, usePendingUserInputAnswers } from "../../questionAttachments";
import { runKeybindingCommand } from "../../shortcuts/commandRunner";
import { readThreadShell } from "../../state/entities";
import { readEnvironmentScope } from "../../state/session";
import {
  childThreadApprovalsAtom,
  environmentThreadDetails,
  environmentThreadShells,
} from "../../state/threads";
import { toastManager } from "../ui/toast";
import type { ChatComposerProps } from "./ChatComposer";

export function openNextUnreadThread(m: MessageResolver): void {
  if (readUpNext() !== null) return advanceUpNextAfterSend();
  // The sidebar runs it; without a sidebar no thread is in view.
  if (runKeybindingCommand("thread.nextUnread")) return;
  toastManager.add({ type: "info", title: m(msg("No unread threads in view")) });
}

/**
 * Whether the thread is loaded and nothing in it waits for the user. Read from the stores, because
 * the composer renders a loaded draft, request or reopened edit some time after they hold it.
 */
function threadIsKnownEmpty(threadRef: ScopedThreadRef, asksMayWait = false): boolean {
  const { data, status } = appAtomRegistry.get(environmentThreadDetails.stateAtom(threadRef));
  if (Option.isNone(data)) return status === "deleted";
  const requests = appAtomRegistry.get(environmentThreadDetails.pendingRequestsAtom(threadRef));
  const asks = requests !== null && requests.approvals.length + requests.userInputs.length > 0;
  if (asks && !asksMayWait) return false;
  // Details can predate a request that the thread list already shows; a reopened thread is `live`
  // before its new subscription catches up. The shell's flags also count a sign-in in a background
  // command, which has nothing to answer here, so this reads the request itself.
  const listed = readThreadShell(threadRef)?.source.pendingRuntimeRequest?.kind;
  if (!asksMayWait && listed && listed !== "auth_refresh" && listed !== "dynamic_tool_call")
    return false;
  const drafts = useComposerDraftStore.getState();
  if (composerDraftHasUserContent(drafts.getComposerDraft(threadRef))) return false;
  // As in `useQueuedRunEdit`: only an edit whose message is loaded reopens.
  const { messages, runs } = data.value;
  return !runs.some(
    (run) =>
      composerDraftHasUserContent(
        drafts.getComposerDraft(queuedRunEditDraftId(threadRef, run.id)),
      ) && messages.some((message) => message.id === run.userMessageId),
  );
}

/**
 * Whether the thread list shows a request that the subagent's details are about to bring. Retained
 * details of a reopened thread are `live` before they catch up, so this looks for the request.
 */
function childRequestIsLoading(childRef: ScopedThreadRef): boolean {
  const listed = readThreadShell(childRef)?.source.pendingRuntimeRequest;
  const { data, error, status } = appAtomRegistry.get(environmentThreadDetails.stateAtom(childRef));
  if (!listed || Option.isSome(error) || status === "deleted") return false;
  return Option.isNone(data) || !data.value.runtimeRequests.some(({ id }) => id === listed.id);
}

/** Whether `ChildThreadApprovals` shows an approval to answer above the composer, or is about to. */
function childApprovalHolds(threadRef: ScopedThreadRef): boolean {
  const canAnswer = ({ environmentId }: { readonly environmentId: EnvironmentId }) =>
    readEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  return (
    appAtomRegistry
      .get(childThreadApprovalsAtom(threadRef))
      .some(
        ({ approval, thread }) => approval.responseCapability === "live" && canAnswer(thread),
      ) ||
    appAtomRegistry
      .get(environmentThreadShells.childThreadInputsAtom(threadRef))
      .some(
        (child) =>
          child.hasPendingApprovals &&
          canAnswer(child) &&
          childRequestIsLoading(scopeThreadRef(child.environmentId, child.id)),
      )
  );
}

/** A question is open, and the user typed, picked or attached nothing for it. */
function hasOnlyUnansweredQuestions({ environmentId, threadId }: ScopedThreadRef): boolean {
  const requests = appAtomRegistry.get(
    environmentThreadDetails.pendingRequestsAtom({ environmentId, threadId }),
  );
  if (requests === null || requests.userInputs.length === 0) return false;
  const answers = usePendingUserInputAnswers.getState();
  const drafts = useComposerDraftStore.getState();
  return requests.userInputs.every(({ requestId, questions }) =>
    questions.every(({ id }) => {
      const answer = answers[userInputDraftKey(environmentId, threadId, requestId)]?.[id];
      const attached = drafts.getComposerDraft(
        questionAttachmentDraftId(environmentId, threadId, requestId, id),
      );
      return (
        !answer?.customAnswer?.trim() &&
        !answer?.selectedOptionValues?.length &&
        !composerDraftHasUserContent(attached)
      );
    }),
  );
}

const sendsQueuedMessage = (
  threadRef: ScopedThreadRef,
  options: { readonly sendsQueuedMessage?: boolean } | undefined,
) =>
  options?.sendsQueuedMessage === true &&
  appAtomRegistry.get(environmentThreadDetails.queuedCountAtom(threadRef)) > 0;

/**
 * Whether the next key means "go on" where it was pressed. A question with fixed choices makes the
 * composer read-only and moves the focus to its header, and a click on Approve leaves the focus
 * nowhere. Every other place keeps the key: a terminal, a menu, a dialog, a field, a button.
 */
export function takesNextKey(target: EventTarget | null, hasModifier: boolean): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target === document.body || target.matches("[data-pending-user-input-toggle]")) return true;
  // Plain Enter presses a button of Up next, which goes on by itself.
  if (hasModifier && target.closest("[data-up-next], [data-up-next-line]") !== null) return true;
  // A click into the chat focuses the box around the timeline and the composer.
  return target.querySelector("[data-slot=composer-shell]") !== null;
}

/** Fork: the next key of Up next while the composer has no focus, so the key arrives at the window. */
export function advanceWithoutComposerFocus(event: KeyboardEvent): void {
  const threadRef = readUpNext()?.routeRef;
  if (!threadRef || event.defaultPrevented || !isNextKey(event)) return;
  if (!takesNextKey(event.target, event.metaKey || event.ctrlKey)) return;
  const requests = appAtomRegistry.get(environmentThreadDetails.pendingRequestsAtom(threadRef));
  if (requests?.userInputs.length && !hasOnlyUnansweredQuestions(threadRef)) return;
  event.preventDefault();
  if (threadIsKnownEmpty(threadRef, true)) pressUpNext();
}

/**
 * Fork: a send that goes on to another thread only goes on when the composer is empty, whatever the
 * thread is doing. While the thread cannot say yet that it is empty, the key does nothing. False
 * leaves the submission to the normal send.
 */
export function advanceFromEmptyComposer(
  intent: ComposerSubmissionIntent | undefined,
  readContext: (eventTarget: null) => ShortcutMatchContext,
  threadRef: ScopedThreadRef,
  m: MessageResolver,
  options: { readonly sendsQueuedMessage?: boolean } | undefined,
): boolean {
  const goesOn = intent === "next" || intent === "nextUnread";
  if (readUpNext()?.routeKey === scopedThreadKey(threadRef)) {
    goOnAfterAnswer(false);
    if (!goesOn && !(intent === "alternate" && alternateSendGoesOn())) return false;
    const { composerEmpty, dictating } = readContext(null);
    if (!composerEmpty && (dictating || !hasOnlyUnansweredQuestions(threadRef))) {
      goOnAfterAnswer(true);
      return false;
    }
    if (!threadIsKnownEmpty(threadRef, true)) return true;
    if (sendsQueuedMessage(threadRef, options)) return false;
    pressUpNext();
    return true;
  }
  if (!goesOn) return false;
  const context = readContext(null);
  if (!context.composerEmpty) return false;
  if (context.approvalPending || !threadIsKnownEmpty(threadRef)) return true;
  if (childApprovalHolds(threadRef)) return true;
  if (intent === "nextUnread") {
    openNextUnreadThread(m);
    return true;
  }
  // The key is also Send now, which has a message to send.
  if (sendsQueuedMessage(threadRef, options)) return false;
  const advance = planAdvanceToNextThread(threadRef);
  // Without a sidebar there is no list; like after a send, open a new thread in this project.
  if (advance) advance();
  else runKeybindingCommand("chat.newLocal");
  return true;
}

/**
 * Fork: sends a pinned skill with the text and attachments of the composer, as one message. A send
 * that does not leave gives the text back and says why.
 */
function submitPinnedSkill(input: Parameters<typeof submitComposerCommand>[0], name: string): void {
  const report = (message: string | Msg) =>
    void getMessages().then((m) => toastManager.add({ type: "info", title: m(message) }));
  if (!invocableSkills(input.skills).some((skill) => skill.name === name))
    return report(msg`This thread has no skill ${{ name }}`);
  if (input.isEditingQueuedMessage) return report(msg("This message cannot be sent now."));
  if (input.voiceInputActive) return report(msg("Finish dictation first."));
  if (input.composer.isSendBusy) return report(msg("The last message is still being sent."));
  if (input.asksUser) return report(msg("Answer the agent first."));
  let before = "";
  input.editPrompt((prompt) => {
    before = prompt;
    return pinnedSkillPrompt(name, prompt);
  });
  // A new thread starts with it. Any other is queued, and the server starts it once idle.
  const mode = input.composer.routeKind === "draft" ? "auto" : "queue";
  const options = { fromShortcut: true, sendsQueuedMessage: false } as const;
  if (input.submit(undefined, mode, "foreground", options) !== false) return;
  input.editPrompt(() => before);
  report(input.sendDisabledReason ?? msg("This message cannot be sent now."));
}

/**
 * Fork: runs a `composer.send*` or `skill.*.run` command from its key or a click; false when it does
 * not apply now.
 */
export function submitComposerCommand(input: {
  readonly command: KeybindingCommand;
  readonly composer: Pick<
    ChatComposerProps,
    "routeKind" | "phase" | "canSteer" | "getShortcutContext" | "isSendBusy"
  >;
  readonly followUpBehavior: ChatComposerProps["settings"]["followUpBehavior"];
  /** The pressed key is also Send now. */
  readonly sharesSendNow: () => boolean;
  readonly submit: (
    event: undefined,
    dispatchMode: ReturnType<typeof resolveComposerDispatchMode>,
    intent: ComposerSubmissionIntent,
    options: { readonly fromShortcut: true; readonly sendsQueuedMessage: boolean },
  ) => unknown;
  readonly skills: ReadonlyArray<ServerProviderSkill>;
  readonly editPrompt: (edit: (prompt: string) => string) => void;
  readonly voiceInputActive: boolean;
  readonly isEditingQueuedMessage: boolean;
  /** An approval or a question is open. */
  readonly asksUser: boolean;
  readonly sendDisabledReason: string | null;
}): boolean {
  const { phase, canSteer, getShortcutContext } = input.composer;
  const running = phase === "running" || phase === "connecting";
  const skill = skillNameFromCommand(input.command);
  if (skill !== null) {
    submitPinnedSkill(input, skill);
    return true;
  }
  const goesOn =
    input.command === "composer.sendAndNextThread" ||
    input.command === "composer.sendAndNextUnread";
  if (goesOn && input.composer.routeKind === "draft" && readUpNext()?.routeKey === null) {
    // A new thread without text sends nothing, so the key goes on.
    if (getShortcutContext(null).composerEmpty !== true) return false;
    pressUpNext();
    return true;
  }
  const intent = composerSubmissionIntentForCommand(input.command, {
    isDraftThread: input.composer.routeKind === "draft",
    isRunning: running,
  });
  if (intent === null) return false;
  input.submit(
    undefined,
    resolveComposerDispatchMode({
      running,
      alternateModifier: intent === "alternate",
      activeTurnDefault: input.followUpBehavior,
      canSteer,
    }),
    intent,
    {
      fromShortcut: true,
      // With text the key sends the text.
      sendsQueuedMessage:
        intent === "next" &&
        getShortcutContext(null).composerEmpty === true &&
        input.sharesSendNow(),
    },
  );
  return true;
}
