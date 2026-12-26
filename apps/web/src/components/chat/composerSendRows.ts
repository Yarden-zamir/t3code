import type { KeybindingCommand } from "@t3tools/contracts/keybindings";

import { COMPOSER_SEND_VARIANT_COMMANDS, type ComposerSendVariantCommand } from "~/composer-logic";
import type { NamedCommand } from "../focusLevels/ShortcutHint";

/**
 * Fork: the send rows of the send button's tooltip. Saving a queued message and Resume take every
 * send key, so they have no rows.
 */
export function composerSendRows(
  variants: Record<ComposerSendVariantCommand, { readonly name: string }>,
  onSubmitCommand: (command: KeybindingCommand) => boolean,
  state: { readonly takesEverySend: boolean; readonly canSteer: boolean },
): NamedCommand[] {
  if (state.takesEverySend) return [];
  return COMPOSER_SEND_VARIANT_COMMANDS.filter(
    (command) => state.canSteer || command !== "composer.sendAlternate",
  ).map((command) => ({
    command,
    name: variants[command].name,
    run: () => void onSubmitCommand(command),
  }));
}
