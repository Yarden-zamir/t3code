/** Fork: the order of a thread search with `@`: what is still open, then what is settled. */
import type { CommandPaletteQueryFilter } from "@t3tools/shared/forkPaletteQuery";
import {
  type RankedSearchItem,
  rankMessageMatches,
  rankSearchGroups,
} from "@t3tools/shared/paletteSearch";

interface ThreadMatch {
  readonly score: number;
  readonly quality: number;
  readonly strong: boolean;
  readonly linked?: boolean;
  readonly pickedExactly?: boolean;
  readonly contextOnly?: boolean;
  readonly settled?: boolean;
}

/** The query is the whole title; `WHOLE_NAME` of `@t3tools/shared/paletteSearch`. */
const WHOLE_TITLE = 1.5;

/** Lower comes first. */
function tier(match: ThreadMatch): number {
  // The query names this one thread, or the person picked it for this query before.
  if (match.linked || match.pickedExactly || match.quality >= WHOLE_TITLE) return 0;
  // Only a project, a machine or the middle of a word matches: less than a settled thread's title.
  const weak = match.contextOnly === true || !match.strong;
  return (weak ? 3 : 1) + (match.settled ? 1 : 0);
}

/** Keeps the order of `ranked` inside each tier. */
export function openThreadsFirst<T extends { readonly match: ThreadMatch }>(
  ranked: ReadonlyArray<T>,
): T[] {
  return [...ranked].sort((left, right) => tier(left.match) - tier(right.match));
}

/** `rankSearchGroups` for the palette. With `@`, no limit may cut an open thread before the sort. */
export function rankPaletteGroups<G, T, M extends ThreadMatch>(
  filter: CommandPaletteQueryFilter,
  groups: ReadonlyArray<{
    readonly group: G;
    readonly items: ReadonlyArray<T>;
    readonly limit?: number;
  }>,
  score: (item: T, options: { readonly typos: boolean }, group: G) => M | null,
): Array<{ readonly group: G; readonly ranked: ReadonlyArray<RankedSearchItem<T, M>> }> {
  if (filter !== "threads") return rankSearchGroups(groups, score);
  return rankSearchGroups(
    groups.map(({ group, items }) => ({ group, items })),
    score,
  ).map(({ group, ranked }) => ({ group, ranked: openThreadsFirst(ranked) }));
}

/** Rows without a rank of their own, such as recent threads. */
export function openFirst<T>(
  items: ReadonlyArray<T>,
  isSettled: (item: T) => boolean | undefined,
): T[] {
  return [...items].sort(
    (left, right) => Number(isSettled(left) ?? false) - Number(isSettled(right) ?? false),
  );
}

/** `rankMessageMatches` for the palette, sorted before a limit cuts the list. */
export function rankPaletteMessages<T extends Parameters<typeof rankMessageMatches>[0][number]>(
  filter: CommandPaletteQueryFilter,
  matches: ReadonlyArray<T>,
  subjectOf: Parameters<typeof rankMessageMatches<T>>[1],
  normalizedQuery: string,
  now: number,
): T[] {
  const ranked = rankMessageMatches(matches, subjectOf, normalizedQuery, now, {
    withoutTitleMatches: true,
  });
  return filter === "threads" ? openFirst(ranked, (match) => subjectOf(match)?.settled) : ranked;
}
