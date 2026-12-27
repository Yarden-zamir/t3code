import { skillNameFromCommand } from "@t3tools/contracts/forkKeybindings";
import type { KeybindingCommand } from "@t3tools/contracts/keybindings";

import type { ComposerHandleRef } from "../../composerHandleContext";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { type CommandRunner, registerCommandRunner } from "../../shortcuts/commandRunner";
import { primaryServerKeybindingsAtom } from "../../state/server";
import { COMPOSER_EDITOR_SELECTOR } from "../focusLevels/focusLevels";
import type { ChatComposerHandle } from "./ChatComposer";
import { isPlainEnter } from "./plainEnter";
import type { ChatShortcutCommands } from "./useChatShortcuts";

export const isSkillCommand = (command: KeybindingCommand) =>
  skillNameFromCommand(command) !== null;

/** The bound `skill.<name>.run` commands. They work from the timeline too, and not while held. */
export function skillShortcutCommands(composerRef: ComposerHandleRef): ChatShortcutCommands {
  const bound = appAtomRegistry
    .get(primaryServerKeybindingsAtom)
    .filter((rule) => isSkillCommand(rule.command));
  return Object.fromEntries(
    bound.map(({ command }) => [
      command,
      ({ event }: { readonly event: KeyboardEvent }) => {
        if (event.isComposing || event.keyCode === 229) return false;
        if (!event.repeat) composerRef.current?.submitCommand(command, event);
      },
    ]),
  );
}

/** A `composer.send*` command, from its key or a row click. A key it does not take goes on to the editor. */
export const submit =
  (composerRef: ComposerHandleRef, command: Parameters<ChatComposerHandle["submitCommand"]>[0]) =>
  ({ event }: { readonly event: KeyboardEvent }) => {
    if (event.isComposing || event.keyCode === 229 || isPlainEnter(event)) return false;
    // A key outside the editor, such as in a rename field, does not send. A synthetic run has no target.
    if (
      event.target !== null &&
      !(event.target instanceof Element && event.target.closest(COMPOSER_EDITOR_SELECTOR))
    )
      return false;
    if (event.repeat) return;
    if (composerRef.current?.submitCommand(command, event) !== true) return false;
  };

/**
 * Lets the main window's chat run clicked command names; a side chat leaves them to it.
 * Limit: a click in a thread pop-out runs the main window's handler. Revisit when pop-outs
 * leave Labs.
 */
export const registerMainRunner = (isMain: boolean, runner: CommandRunner) =>
  isMain ? registerCommandRunner(runner) : undefined;
