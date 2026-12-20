/**
 * Fork: command palette query prefixes, shared by the web and mobile palettes. `>` keeps only
 * actions (upstream), `@` keeps only threads.
 */
export type CommandPaletteQueryFilter = "actions" | "threads" | null;

export const COMMAND_PALETTE_FILTER_PREFIX = { actions: ">", threads: "@" } as const;

/** The active prefix filter and the query without its prefix. */
export function parseCommandPaletteQuery(query: string): {
  readonly filter: CommandPaletteQueryFilter;
  readonly search: string;
} {
  if (query.startsWith(COMMAND_PALETTE_FILTER_PREFIX.actions)) {
    return { filter: "actions", search: query.slice(1) };
  }
  if (query.startsWith(COMMAND_PALETTE_FILTER_PREFIX.threads)) {
    return { filter: "threads", search: query.slice(1) };
  }
  return { filter: null, search: query };
}
