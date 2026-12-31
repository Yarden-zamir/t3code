import type { ForkKeybindingCommand } from "@t3tools/contracts/forkKeybindings";
import {
  COMMAND_PALETTE_FILTER_PREFIX,
  type CommandPaletteQueryFilter,
  parseCommandPaletteQuery,
} from "@t3tools/shared/forkPaletteQuery";
import { openFirst, rankPaletteGroups } from "@t3tools/client-runtime/fork/openThreadsFirst";

import type { CommandPaletteGroup } from "./CommandPalette.logic";

export { type CommandPaletteQueryFilter, parseCommandPaletteQuery, rankPaletteGroups };

const isSettled = (item: CommandPaletteGroup["items"][number]) =>
  item.kind === "action" && item.threadSearch?.settled;

/** The words to search threads for. */
export const threadQueryOf = (query: ReturnType<typeof parseCommandPaletteQuery>) =>
  query.filter === "actions" ? "" : query.search;

/** The `>` or `@` filter of the palette. In a submenu `@` is plain text, because it has no threads. */
export function paletteFilter(input: { readonly query: string; readonly isInSubmenu: boolean }) {
  const parsed = parseCommandPaletteQuery(input.query);
  const filter = input.isInSubmenu && parsed.filter === "threads" ? null : parsed.filter;
  return {
    filter,
    isActionsFilter: filter === "actions",
    searchQuery: filter ? parsed.search : input.query,
    /** What the palette lists before a word is typed after the prefix. */
    withoutQuery: (groups: ReadonlyArray<CommandPaletteGroup>) =>
      groups
        .filter((group) => group.value === (filter === "actions" ? "actions" : "recent-threads"))
        .map((group) => ({ ...group, items: openFirst(group.items, isSettled) })),
  };
}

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
