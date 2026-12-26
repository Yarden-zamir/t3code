import type { KeybindingCommand } from "@t3tools/contracts/keybindings";
import type { ComposerHandleRef } from "../../composerHandleContext";
import type { BranchToolbarHandle } from "../BranchToolbar";
import { COMPOSER_EDITOR_SELECTOR } from "../focusLevels/focusLevels";
import { closeOpenPopups } from "../ui/open-popups";
import type { ChatComposerHandle } from "./ChatComposer";
import type { ChatShortcutCommands, ChatShortcutHandler } from "./useChatShortcuts";

const COMPOSER_SHORTCUT_KEYS = [
  "modelPicker.toggle",
  "composer.increaseEffort",
  "composer.decreaseEffort",
  "composer.host",
  "composer.effort",
  "composer.mode",
  "composer.workspace",
  "composer.branch",
  "composer.previousWorktree",
  "composer.toggleCompactBeforeSend",
  "composer.sendAlternate",
  "composer.sendBackground",
  "composer.sendAndNewThread",
  "composer.sendAndNextThread",
  "composer.sendAndNextUnread",
  "chat.compactContext",
] as const satisfies readonly KeybindingCommand[];

export const COMPOSER_SHORTCUT_COMMANDS: ReadonlySet<KeybindingCommand> = new Set(
  COMPOSER_SHORTCUT_KEYS,
);

const openControl =
  (composerRef: ComposerHandleRef, control: Parameters<ChatComposerHandle["openControl"]>[0]) =>
  ({ event }: { readonly event: KeyboardEvent }) => {
    if (!event.repeat) composerRef.current?.openControl(control);
  };

/**
 * A `composer.send*` command, from its key or a click on its row. A send that does not apply goes
 * on to the editor, and so does Enter: a menu, a code block or a software keyboard can need it.
 */
const submit =
  (composerRef: ComposerHandleRef, command: Parameters<ChatComposerHandle["submitCommand"]>[0]) =>
  ({ event }: { readonly event: KeyboardEvent }) => {
    if (event.isComposing || event.keyCode === 229) return false;
    // A key outside the editor, such as in a rename field, does not send. A synthetic run has no target.
    if (
      event.target !== null &&
      !(event.target instanceof Element && event.target.closest(COMPOSER_EDITOR_SELECTOR))
    )
      return false;
    if (event.repeat) return;
    if (event.key === "Enter" || !composerRef.current?.submitCommand(command)) return false;
  };

/** Chords that open or step the composer's controls and its branch toolbar. Held keys do not repeat them. */
export function composerShortcutCommands(
  composerRef: ComposerHandleRef,
  branchToolbarRef: { readonly current: BranchToolbarHandle | null },
): ChatShortcutCommands {
  return {
    "modelPicker.toggle": ({ event }) => {
      if (event.repeat || !composerRef.current) return;
      if (!composerRef.current.isModelPickerOpen()) closeOpenPopups();
      composerRef.current.toggleModelPicker();
    },
    "composer.increaseEffort": ({ event }) => {
      if (!event.repeat) composerRef.current?.stepReasoningEffort(1);
    },
    "composer.decreaseEffort": ({ event }) => {
      if (!event.repeat) composerRef.current?.stepReasoningEffort(-1);
    },
    "composer.host": openControl(composerRef, "composer.host"),
    "composer.effort": openControl(composerRef, "composer.effort"),
    "composer.mode": openControl(composerRef, "composer.mode"),
    "composer.workspace": openControl(composerRef, "composer.workspace"),
    "composer.branch": ({ event }) => {
      if (!event.repeat) branchToolbarRef.current?.openBranchPicker();
    },
    "composer.previousWorktree": ({ event }) => {
      if (!event.repeat) branchToolbarRef.current?.usePreviousWorktree();
    },
    "composer.toggleCompactBeforeSend": ({ event }) => {
      if (composerRef.current?.isCompactBeforeSendShown() !== true) return false;
      if (!event.repeat) composerRef.current.toggleCompactBeforeSend();
    },
    "composer.sendAlternate": submit(composerRef, "composer.sendAlternate"),
    "composer.sendBackground": submit(composerRef, "composer.sendBackground"),
    "composer.sendAndNewThread": submit(composerRef, "composer.sendAndNewThread"),
    "composer.sendAndNextThread": submit(composerRef, "composer.sendAndNextThread"),
    "composer.sendAndNextUnread": submit(composerRef, "composer.sendAndNextUnread"),
    "chat.compactContext": ({ event }) => {
      if (composerRef.current?.canCompactContext() !== true) return false;
      if (!event.repeat) composerRef.current.compactContext();
    },
  } satisfies Record<(typeof COMPOSER_SHORTCUT_KEYS)[number], ChatShortcutHandler>;
}
