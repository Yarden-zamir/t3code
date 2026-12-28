/** Fork: which key goes on from the open thread, as the user bound it. */
import { composerRequiresModifier } from "@t3tools/client-runtime/composer-shortcut-context";
import type { ResolvedKeybindingsConfig } from "@t3tools/contracts/keybindings";
import type { ClientSettings } from "@t3tools/contracts/settings";

import {
  resolveShortcutCommand,
  type ShortcutEventLike,
  shortcutLabelForCommand,
} from "../keybindings";

const NEXT = "composer.sendAndNextThread";

export interface NextKeyContext {
  readonly isRunning: boolean;
  readonly sendShortcut: ClientSettings["sendShortcut"];
  /** What the composer holds. A press with nothing to send is about an empty one. */
  readonly prompt: string;
  /** The composer holds something, also without text: a file or an image. */
  readonly hasContent?: boolean;
  /** A queued message waits, so its own key sends it. */
  readonly hasQueue: boolean;
  readonly platform?: string;
}

function resolve(keybindings: ResolvedKeybindingsConfig, input: NextKeyContext) {
  const isEmpty = input.prompt.trim() === "" && input.hasContent !== true;
  // On Windows and Linux "Send now" has the same default key. With an empty queue it does nothing.
  const bindings = input.hasQueue
    ? keybindings
    : keybindings.filter(({ command }) => command !== "thread.steerQueuedMessage");
  const optionsFor = (isRunning: boolean) => ({
    ...(input.platform === undefined ? {} : { platform: input.platform }),
    context: {
      composerFocus: true,
      composerEmpty: isEmpty,
      // A new thread uses the key too, whatever its `when` says.
      draftThreadRoute: false,
      turnRunning: isRunning,
      composerRequiresModifier: composerRequiresModifier(input.sendShortcut, input.prompt),
    },
  });
  const options = optionsFor(input.isRunning);
  // The default key does not work while a turn runs, and a thread that asks something runs. From
  // an empty composer it goes on too, because its other send has nothing to send.
  return isEmpty && shortcutLabelForCommand(bindings, NEXT, options) === null
    ? { bindings, options: optionsFor(false) }
    : { bindings, options };
}

export function nextKeyLabel(keybindings: ResolvedKeybindingsConfig, input: NextKeyContext) {
  const { bindings, options } = resolve(keybindings, input);
  return shortcutLabelForCommand(bindings, NEXT, options);
}

export function matchesNextKey(
  event: ShortcutEventLike,
  keybindings: ResolvedKeybindingsConfig,
  input: NextKeyContext,
): boolean {
  const { bindings, options } = resolve(keybindings, input);
  const command = resolveShortcutCommand(event, bindings, options);
  // "Send and go to the next unread thread" follows the list too.
  return command === NEXT || command === "composer.sendAndNextUnread";
}
