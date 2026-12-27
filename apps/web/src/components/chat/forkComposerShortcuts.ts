import { skillNameFromCommand } from "@t3tools/contracts/forkKeybindings";
import type { KeybindingCommand } from "@t3tools/contracts/keybindings";

import type { ComposerHandleRef } from "../../composerHandleContext";
import { isEditableFocused } from "../../lib/editableFocus";
import { type CommandRunner, registerCommandRunner } from "../../shortcuts/commandRunner";
import { COMPOSER_EDITOR_SELECTOR, focusLevelOf } from "../focusLevels/focusLevels";
import { isPlainEnter } from "./plainEnter";

export const isSkillCommand = (command: KeybindingCommand) =>
  skillNameFromCommand(command) !== null;

/** Whether the key was pressed in the composer's editor, or for a skill in the thread's timeline. */
function takesKey(command: KeybindingCommand, target: EventTarget | null): boolean {
  // A synthetic run, such as a clicked command name, has no target.
  if (target === null) return true;
  if (target instanceof Element && target.closest(COMPOSER_EDITOR_SELECTOR)) return true;
  return (
    isSkillCommand(command) && focusLevelOf(target) === "timeline" && !isEditableFocused(target)
  );
}

/** A `composer.send*` or `skill.*.run` command, from its key or a click. A key it does not take goes on. */
export const submit =
  (composerRef: ComposerHandleRef, command: KeybindingCommand) =>
  ({ event }: { readonly event: KeyboardEvent }) => {
    if (event.isComposing || event.keyCode === 229 || isPlainEnter(event)) return false;
    if (!takesKey(command, event.target)) return false;
    if (event.repeat) return;
    if (composerRef.current?.submitCommand(command, event) !== true) return false;
  };

/**
 * Lets the main window's chat run clicked command names; a side chat leaves them to it.
 * Limit: a click in a thread pop-out runs the main window's handler. Revisit when pop-outs
 * leave Labs.
 */
export const registerMainRunner = (embedded: boolean, view: Window, runner: CommandRunner) =>
  embedded || view !== window ? undefined : registerCommandRunner(runner);
