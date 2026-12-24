import type { ForkKeybindingCommand } from "@t3tools/contracts/forkKeybindings";
import {
  COMMAND_PALETTE_FILTER_PREFIX,
  type CommandPaletteQueryFilter,
} from "@t3tools/shared/forkPaletteQuery";

export {
  type CommandPaletteQueryFilter,
  parseCommandPaletteQuery,
} from "@t3tools/shared/forkPaletteQuery";

/** Fork: the `commandPalette.actions` and `commandPalette.threads` commands open the palette with `>` or `@` typed. */
export const COMMAND_PALETTE_FILTER_COMMANDS = {
  "commandPalette.actions": "actions",
  "commandPalette.threads": "threads",
} as const satisfies Partial<
  Record<ForkKeybindingCommand, Exclude<CommandPaletteQueryFilter, null>>
>;

export const COMMAND_PALETTE_FILTER_COMMAND_IDS = Object.keys(
  COMMAND_PALETTE_FILTER_COMMANDS,
) as Array<keyof typeof COMMAND_PALETTE_FILTER_COMMANDS>;

export function commandPaletteFilterPrefix(filter: Exclude<CommandPaletteQueryFilter, null>) {
  return COMMAND_PALETTE_FILTER_PREFIX[filter];
}
