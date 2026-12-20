import type { ForkKeybindingCommand } from "@t3tools/contracts";

/**
 * Fork: palette query prefixes. `>` keeps only actions (upstream), `@` keeps only threads.
 * The `commandPalette.actions` and `commandPalette.threads` commands open the palette with one typed.
 */
export type CommandPaletteQueryFilter = "actions" | "threads" | null;

const PREFIX_BY_FILTER = { actions: ">", threads: "@" } as const;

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
  return PREFIX_BY_FILTER[filter];
}

/** The active prefix filter and the query without its prefix. */
export function parseCommandPaletteQuery(query: string): {
  readonly filter: CommandPaletteQueryFilter;
  readonly search: string;
} {
  if (query.startsWith(PREFIX_BY_FILTER.actions)) {
    return { filter: "actions", search: query.slice(1) };
  }
  if (query.startsWith(PREFIX_BY_FILTER.threads)) {
    return { filter: "threads", search: query.slice(1) };
  }
  return { filter: null, search: query };
}
