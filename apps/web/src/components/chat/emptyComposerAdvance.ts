import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { invocableSkills, pinnedSkillPrompt } from "@t3tools/client-runtime/fork/pinnedSkills";
import { resolveComposerDispatchMode } from "@t3tools/client-runtime/state/composer-dispatch";
import { isInSideChatPane } from "../../lib/sideChatPane";
import { hasActiveVoiceInputMatching } from "../../speech/voiceInputSession";
import {
  seedUserInputDraftAnswers,
  userInputDraftKey,
} from "@t3tools/client-runtime/state/thread-requests";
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
  goOn,
  goOnAfterSend,
  isNextKey,
  readUpNext,
  useUpNextStore,
} from "../../upNext/upNextStore";
import {
  type ComposerSubmissionIntent,
  composerSubmissionIntentForCommand,
  composerSubmissionIntentForKey,
} from "../../composer-logic";
import {
  composerDraftHasUserContent,
  queuedRunEditDraftId,
  useComposerDraftStore,
} from "../../composerDraftStore";
import type { MessageResolver } from "../../i18n/messages";
import type { ShortcutMatchContext } from "../../keybindings";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { buildPendingUserInputAnswers } from "@t3tools/client-runtime/state/pending-user-input";
import {
  countQuestionAttachments,
  questionAttachmentDraftId,
  usePendingUserInputAnswers,
  usePendingUserInputQuestionIndex,
} from "../../questionAttachments";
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
import { goOnWithAnswer, isAnswerUnderway } from "../../upNext/goOnWhenSent";
import { pendingDraftWork } from "./pendingDraftWork";
import { hasPendingKeys } from "./pendingKeys";
import { countPreparingComposerImages } from "./preparingComposerImages";
import { heldComposerRequests } from "./useComposerTypingGuard";

export { leave as go } from "../../upNext/goOnWhenSent";

export function openNextUnreadThread(m: MessageResolver, threadKey: string): void {
  const goOnFromThread = goOnAfterSend(threadKey);
  if (goOnFromThread !== null) return goOnFromThread();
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

/** The next key must not answer such a question, although an optional one could be sent empty. */
export const isUntouchedQuestion = (question: ComposerContent | null) =>
  question !== null && !question.hasContent && !question.isAttaching;

/** An attachment that is still on its way into the draft, or a pasted key that is not stored yet. */
const isAttaching = (draftKey: string) =>
  countPreparingComposerImages(draftKey) > 0 ||
  pendingDraftWork.has(draftKey) ||
  hasPendingKeys(draftKey);

interface ComposerContent {
  readonly hasContent: boolean;
  /** Something is still on its way into it. */
  readonly isAttaching: boolean;
}

/**
 * Whether the next key has something to send. A question owns the composer, so the draft and the
 * queue of the thread wait behind it.
 */
export function hasSomethingToSend(composer: {
  readonly question: ComposerContent | null;
  readonly draft: ComposerContent;
  readonly queuedCount: number;
}): boolean {
  const { question, draft, queuedCount } = composer;
  const shown = question ?? draft;
  return shown.hasContent || shown.isAttaching || (question === null && queuedCount > 0);
}

/** The open question of the thread, unless the composer holds it back while the user types. */
function shownQuestion(threadRef: ScopedThreadRef) {
  const { environmentId, threadId } = threadRef;
  const request = appAtomRegistry.get(
    environmentThreadDetails.pendingRequestsAtom({ environmentId, threadId }),
  )?.userInputs[0];
  const held = heldComposerRequests.get(scopedThreadKey(threadRef));
  return request === undefined || held?.has(request.requestId) ? null : request;
}

/**
 * The question that the composer shows. It has something to send with a picked, typed or suggested
 * answer or a file of the active question, and when the whole request is answered: the user touched
 * it, and what is left is optional.
 */
function readQuestion(threadRef: ScopedThreadRef): ComposerContent | null {
  const { environmentId, threadId } = threadRef;
  const request = shownQuestion(threadRef);
  if (request === null) return null;
  const { requestId, questions } = request;
  const key = userInputDraftKey(environmentId, threadId, requestId);
  const stored = usePendingUserInputAnswers.getState()[key] ?? {};
  const filesOf = (questionId: string) =>
    questionAttachmentDraftId(environmentId, threadId, requestId, questionId);
  return questionContent({
    questions,
    answers: Object.fromEntries(
      Object.entries(seedUserInputDraftAnswers(questions, stored)).map(([id, answer]) => [
        id,
        { ...answer, attachmentCount: countQuestionAttachments([filesOf(id)]) },
      ]),
    ),
    touchedIds: questions
      .filter(({ id }) => id in stored || countQuestionAttachments([filesOf(id)]) > 0)
      .map(({ id }) => id),
    index: usePendingUserInputQuestionIndex.getState()[key] ?? 0,
    isAttaching: (id) => isAttaching(filesOf(id)),
  });
}

/** See `readQuestion`. */
export function questionContent(input: {
  readonly questions: Parameters<typeof buildPendingUserInputAnswers>[0];
  readonly answers: Parameters<typeof buildPendingUserInputAnswers>[1];
  readonly touchedIds: ReadonlyArray<string>;
  readonly index: number;
  readonly isAttaching: (questionId: string) => boolean;
}): ComposerContent {
  const { questions, answers, touchedIds } = input;
  const active = questions[Math.min(input.index, questions.length - 1)];
  if (active === undefined) return { hasContent: false, isAttaching: false };
  const answer = answers[active.id];
  const hasAnswer =
    (active.allowCustomAnswer !== false && (answer?.customAnswer ?? "").trim() !== "") ||
    (answer?.selectedOptionValues?.length ?? 0) > 0 ||
    (answer?.attachmentCount ?? 0) > 0;
  const isComplete =
    touchedIds.length > 0 && buildPendingUserInputAnswers(questions, answers) !== null;
  return { hasContent: hasAnswer || isComplete, isAttaching: input.isAttaching(active.id) };
}

const sendsQueuedMessage = (
  threadRef: ScopedThreadRef,
  options: { readonly sendsQueuedMessage?: boolean } | undefined,
) =>
  options?.sendsQueuedMessage === true &&
  appAtomRegistry.get(environmentThreadDetails.queuedCountAtom(threadRef)) > 0;

// The user moved the focus to the header of the question, so Enter folds it as on any button.
let choseQuestionHeader = false;
const QUESTION_HEADER = "[data-pending-user-input-toggle]";

/** Notes whether the focus of a question header came from the user or from opening the thread. */
export function observeQuestionHeader(event: KeyboardEvent | PointerEvent): void {
  const onHeader =
    event.target instanceof Element && event.target.closest(QUESTION_HEADER) !== null;
  // Tab can be on its way to the header. Any other key or click elsewhere can open a thread.
  if (event instanceof KeyboardEvent && event.key === "Tab") choseQuestionHeader = true;
  else if (event instanceof PointerEvent || !onHeader) choseQuestionHeader = onHeader;
}

/**
 * An open question can have no text field, so opening its thread would leave the focus in the
 * sidebar. The next key and the number keys of the answers need it on the question.
 */
export function focusQuestion(root: HTMLElement): void {
  if (readUpNext() === null || window.matchMedia("(pointer: coarse)").matches) return;
  if (root.contains(root.ownerDocument.activeElement)) return;
  root.querySelector<HTMLElement>(QUESTION_HEADER)?.focus({ preventScroll: true });
}

/**
 * Whether the next key means "go on" where it was pressed: in the composer of the main chat, and
 * where opening a thread or a click on Approve leaves the focus. Every other place keeps the key: a
 * terminal, a menu, a dialog, a field, a button, a side chat.
 */
export function takesNextKey(target: EventTarget | null, hasModifier: boolean): boolean {
  if (!(target instanceof HTMLElement) || isInSideChatPane(target)) return false;
  if (target === document.body || target.closest('[data-testid="composer-editor"]')) return true;
  if (target.matches(QUESTION_HEADER)) return !choseQuestionHeader;
  // Plain Enter presses a button of Up next, which goes on by itself.
  if (hasModifier && target.closest("[data-up-next-line]") !== null) return true;
  // A click into the chat focuses the box around the timeline and the composer.
  return target.querySelector("[data-slot=composer-shell]") !== null;
}

/** What the next key would send from the open thread or draft of the main window. Null: nothing. */
function sendOfNextKey(): "answer" | "firstMessage" | "message" | null {
  const { route, routeKey } = readUpNext() ?? {};
  if (!route || !routeKey) return null;
  const threadRef = typeof route === "string" ? null : route;
  const question = threadRef === null ? null : readQuestion(threadRef);
  const draft = {
    hasContent: composerDraftHasUserContent(
      useComposerDraftStore.getState().getComposerDraft(route),
    ),
    isAttaching: isAttaching(threadRef === null ? routeKey : scopedThreadKey(threadRef)),
  };
  const queuedCount =
    threadRef === null
      ? 0
      : appAtomRegistry.get(environmentThreadDetails.queuedCountAtom(threadRef));
  if (question === null && useUpNextStore.getState().passingDraft === routeKey) return null;
  if (!hasSomethingToSend({ question, draft, queuedCount })) return null;
  return question !== null ? "answer" : threadRef === null ? "firstMessage" : "message";
}

/**
 * Whether the key that is handled right now is the next key and sends an answer or a first message.
 * Other bindings have the same key there: an answer while the agent runs, and a new thread. It asks
 * the event itself, so the order of the listeners does not matter.
 */
function isNextKeyWithOwnMeaning(): boolean {
  // Unit tests of the composer's keys have no window.
  const event = typeof window === "undefined" ? undefined : window.event;
  if (event === undefined || !(event instanceof KeyboardEvent) || event.type !== "keydown")
    return false;
  if (event.isComposing || event.keyCode === 229 || event.repeat) return false;
  if (!takesNextKey(event.target, event.metaKey || event.ctrlKey)) return false;
  const send = sendOfNextKey();
  // A question owns the composer, whose own text waits behind it, so the key is the one of an empty
  // composer, as the line shows it.
  if (send === "answer") return isNextKey(event);
  return send === "firstMessage" && isNextKey(event, { sends: true });
}

/** The intent of a key in the composer, with the meaning that Up next gives it. */
export function intentForKey(input: Parameters<typeof composerSubmissionIntentForKey>[0]) {
  const { event, isSoftwareKeyboardOpen, hasSoftwareKeyboard } = input;
  const isSoftwareEnter =
    event.key === "Enter" &&
    !(event.metaKey || event.ctrlKey) &&
    (isSoftwareKeyboardOpen || (hasSoftwareKeyboard && event.code === ""));
  return !isSoftwareEnter && isNextKeyWithOwnMeaning()
    ? "next"
    : composerSubmissionIntentForKey(input);
}

/**
 * Fork: the next key of Up next, before the composer sees it. It goes on when there is nothing to
 * send: an empty composer, also of a new thread, and a question that has no answer yet. With text,
 * an answer or a queued message the key belongs to the composer, which sends that.
 */
export function takeNextKey(event: KeyboardEvent): void {
  const { route, routeKey } = readUpNext() ?? {};
  if (!route || !routeKey || event.defaultPrevented) return;
  if (!isNextKey(event) && !isNextKey(event, { sends: true })) return;
  if (event.isComposing || event.keyCode === 229) return;
  if (!takesNextKey(event.target, event.metaKey || event.ctrlKey)) return;
  if (hasActiveVoiceInputMatching(() => true)) return;
  const threadRef = typeof route === "string" ? null : route;
  const request = threadRef === null ? null : shownQuestion(threadRef);
  const take = () => {
    event.preventDefault();
    event.stopImmediatePropagation();
  };
  // The composer refuses every send while an answer is on its way.
  if (threadRef !== null && request !== null && isAnswerUnderway(threadRef, request.requestId)) {
    take();
    if (!event.repeat) goOnWithAnswer(threadRef, request.requestId);
    return;
  }
  const send = sendOfNextKey();
  if (send !== null) {
    // A question without a text field has the focus on its header, where no composer listens.
    const onHeader = event.target instanceof Element && event.target.matches(QUESTION_HEADER);
    if (send !== "answer" || !onHeader) return;
    take();
    if (!event.repeat) runKeybindingCommand("composer.sendAndNextThread");
    return;
  }
  if (!isNextKey(event)) return;
  take();
  // A reopened queued message is an edit that is not in the composer yet.
  const isPassing = useUpNextStore.getState().passingDraft === routeKey;
  if (isPassing || request !== null || threadRef === null || threadIsKnownEmpty(threadRef, true)) {
    goOn({ kind: "press" });
  }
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
  if (!goesOn) return false;
  const isOnList = readUpNext()?.routeKey === scopedThreadKey(threadRef);
  const isPassing =
    isOnList && useUpNextStore.getState().passingDraft === scopedThreadKey(threadRef);
  // An older key listener can come before `takeNextKey` and submit what is open.
  if (isPassing || (isOnList && isUntouchedQuestion(readQuestion(threadRef)))) {
    goOn({ kind: "press" });
    return true;
  }
  const context = readContext(null);
  if (!context.composerEmpty) return false;
  // The key passes `takeNextKey` first. A click on a send button and a queued message come here.
  if (isOnList) {
    if (sendsQueuedMessage(threadRef, options)) return false;
    if (threadIsKnownEmpty(threadRef, true)) goOn({ kind: "press" });
    return true;
  }
  if (context.approvalPending || !threadIsKnownEmpty(threadRef)) return true;
  if (childApprovalHolds(threadRef)) return true;
  if (intent === "nextUnread") {
    openNextUnreadThread(m, scopedThreadKey(threadRef));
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
  const isDraftThread = input.composer.routeKind === "draft";
  const asked = composerSubmissionIntentForCommand(input.command, {
    isDraftThread,
    isRunning: running,
  });
  // The shortcuts of the chat come here before the composer sees the key. With Up next, a new thread
  // goes on to the next one as well.
  const goesOnFromDraft =
    isDraftThread && input.command === "composer.sendAndNextThread" && readUpNext() !== null;
  const intent = goesOnFromDraft || isNextKeyWithOwnMeaning() ? "next" : asked;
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
