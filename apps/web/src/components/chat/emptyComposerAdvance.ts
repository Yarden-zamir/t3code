import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { msg } from "gt-react";

import { planAdvanceToNextThread } from "../../advanceToNextThread";
import type { ComposerSubmissionIntent } from "../../composer-logic";
import type { MessageResolver } from "../../i18n/messages";
import type { ShortcutMatchContext } from "../../keybindings";
import { runKeybindingCommand } from "../../shortcuts/commandRunner";
import { toastManager } from "../ui/toast";

export function openNextUnreadThread(m: MessageResolver): void {
  // The sidebar runs it; without a sidebar no thread is in view.
  if (runKeybindingCommand("thread.nextUnread")) return;
  toastManager.add({ type: "info", title: m(msg("No unread threads in view")) });
}

/**
 * Fork: a send that goes on to another thread only goes on when the composer is empty, whatever the
 * thread is doing. False leaves the submission to the normal send.
 */
export function advanceFromEmptyComposer(
  intent: ComposerSubmissionIntent | undefined,
  readContext: (eventTarget: null) => ShortcutMatchContext,
  threadRef: ScopedThreadRef,
  m: MessageResolver,
): boolean {
  if (intent !== "next" && intent !== "nextUnread") return false;
  const context = readContext(null);
  if (!context.composerEmpty) return false;
  // An approval waits for its answer, so an empty send stays with it and does nothing.
  if (context.approvalPending) return true;
  if (intent === "nextUnread") {
    openNextUnreadThread(m);
    return true;
  }
  const advance = planAdvanceToNextThread(threadRef);
  // Without a sidebar there is no list; like after a send, open a new thread in this project.
  if (advance) advance();
  else runKeybindingCommand("chat.newLocal");
  return true;
}
