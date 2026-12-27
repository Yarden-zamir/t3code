import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { resolveComposerDispatchMode } from "@t3tools/client-runtime/state/composer-dispatch";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { KeybindingCommand } from "@t3tools/contracts/keybindings";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { msg } from "gt-react";
import * as Option from "effect/Option";

import { planAdvanceToNextThread } from "../../advanceToNextThread";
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
  // The sidebar runs it; without a sidebar no thread is in view.
  if (runKeybindingCommand("thread.nextUnread")) return;
  toastManager.add({ type: "info", title: m(msg("No unread threads in view")) });
}

/**
 * The request that the thread list shows for a thread: "unseen" while its details are about to
 * bring it, null once they hold its answer. Retained details of a reopened thread are `live` before
 * the new subscription catches up, so only the request itself tells whether they are current. Not
 * the shell's flags: they also count a background wait, which has nothing to answer here.
 */
function listedRequest(threadRef: ScopedThreadRef): "unseen" | "pending" | null {
  const listed = readThreadShell(threadRef)?.source.pendingRuntimeRequest;
  if (!listed || listed.kind === "auth_refresh" || listed.kind === "dynamic_tool_call") return null;
  const { data, error, status } = appAtomRegistry.get(
    environmentThreadDetails.stateAtom(threadRef),
  );
  if (Option.isSome(data)) {
    const { runtimeRequests, turnItems } = data.value;
    const request = runtimeRequests.find(({ id }) => id === listed.id);
    if (request) return request.status === "pending" ? "pending" : null;
    // A secret or link card is listed by its row.
    const card = turnItems.find(({ id }) => String(id) === listed.id);
    if (card) return card.status === "waiting" ? "pending" : null;
  }
  return Option.isNone(error) && status !== "deleted" ? "unseen" : "pending";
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
          listedRequest(scopeThreadRef(child.environmentId, child.id)) === "unseen",
      )
  );
}

/**
 * Whether the thread is loaded and nothing in it waits for the user. Read from the stores, because
 * the composer renders a loaded draft, request or reopened edit some time after they hold it.
 */
function threadIsKnownEmpty(threadRef: ScopedThreadRef): boolean {
  const { data, status } = appAtomRegistry.get(environmentThreadDetails.stateAtom(threadRef));
  if (Option.isNone(data)) return status === "deleted";
  const requests = appAtomRegistry.get(environmentThreadDetails.pendingRequestsAtom(threadRef));
  if (requests !== null && requests.approvals.length + requests.userInputs.length > 0) return false;
  if (listedRequest(threadRef) !== null || childApprovalHolds(threadRef)) return false;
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
  if (intent !== "next" && intent !== "nextUnread") return false;
  const context = readContext(null);
  if (!context.composerEmpty) return false;
  if (context.approvalPending || !threadIsKnownEmpty(threadRef)) return true;
  if (intent === "nextUnread") {
    openNextUnreadThread(m);
    return true;
  }
  // The key is also Send now, which has a message to send.
  if (
    options?.sendsQueuedMessage &&
    appAtomRegistry.get(environmentThreadDetails.queuedCountAtom(threadRef)) > 0
  )
    return false;
  const advance = planAdvanceToNextThread(threadRef);
  // Without a sidebar there is no list; like after a send, open a new thread in this project.
  if (advance) advance();
  else runKeybindingCommand("chat.newLocal");
  return true;
}

/** Fork: runs a `composer.send*` command from its key or a click; false when it does not apply now. */
export function submitComposerCommand(input: {
  readonly command: KeybindingCommand;
  readonly isDraftThread: boolean;
  readonly phase: ChatComposerProps["phase"];
  readonly canSteer: boolean;
  readonly followUpBehavior: ChatComposerProps["settings"]["followUpBehavior"];
  /** The pressed key is also Send now. */
  readonly sharesSendNow: () => boolean;
  readonly getShortcutContext: ChatComposerProps["getShortcutContext"];
  readonly submit: (
    event: undefined,
    dispatchMode: ReturnType<typeof resolveComposerDispatchMode>,
    intent: ComposerSubmissionIntent,
    options: { readonly fromShortcut: true; readonly sendsQueuedMessage: boolean },
  ) => unknown;
}): boolean {
  const running = input.phase === "running" || input.phase === "connecting";
  const intent = composerSubmissionIntentForCommand(input.command, {
    isDraftThread: input.isDraftThread,
    isRunning: running,
  });
  if (intent === null) return false;
  input.submit(
    undefined,
    resolveComposerDispatchMode({
      running,
      alternateModifier: intent === "alternate",
      activeTurnDefault: input.followUpBehavior,
      canSteer: input.canSteer,
    }),
    intent,
    {
      fromShortcut: true,
      // With text the key sends the text.
      sendsQueuedMessage:
        intent === "next" &&
        input.getShortcutContext(null).composerEmpty === true &&
        input.sharesSendNow(),
    },
  );
  return true;
}
