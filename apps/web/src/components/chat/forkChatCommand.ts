import type { KeybindingCommand } from "@t3tools/contracts/keybindings";

import type { ComposerHandleRef } from "../../composerHandleContext";
import type { BranchToolbarHandle } from "../BranchToolbar";
import { composerShortcut } from "./composerShortcuts";
import type { ChatShortcutCommands, ChatShortcutHandler } from "./useChatShortcuts";

export { hasCitableSelection } from "../../lib/forkReplySelection";

/** Fork: runs a command of the open chat without its key, for a click on its name. */
export function runChatCommand(
  chat: {
    readonly enabled: boolean;
    readonly commands: ChatShortcutCommands;
    readonly composerRef: ComposerHandleRef;
    readonly branchToolbarRef: { readonly current: BranchToolbarHandle | null };
    readonly fallback: (command: KeybindingCommand) => ChatShortcutHandler | undefined;
  },
  command: KeybindingCommand,
): boolean {
  if (!chat.enabled) return false;
  const run =
    chat.commands[command] ??
    composerShortcut(command, chat.composerRef, chat.branchToolbarRef) ??
    chat.fallback(command);
  if (!run) return false;
  const event = new KeyboardEvent("keydown", { cancelable: true });
  return run({ event, terminalFocusOwner: null }) !== false;
}
