/** Fork: the order of a thread search with `@`: what is still open, then what is settled. */

interface ThreadMatch {
  readonly quality: number;
  readonly strong: boolean;
  readonly linked?: boolean;
  readonly pickedAt?: number;
  readonly contextOnly?: boolean;
  readonly settled?: boolean;
}

/** The query is the whole title; `WHOLE_NAME` of `@t3tools/shared/paletteSearch`. */
const WHOLE_TITLE = 1.5;

/** Lower comes first. */
function tier(match: ThreadMatch): number {
  // The query names this one thread, or the person picked it for this query before.
  if (match.linked || match.pickedAt !== undefined || match.quality >= WHOLE_TITLE) return 0;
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

/** The same for rows without a match of their own: recent threads and matches in messages. */
export function openItemsFirst<
  T extends { readonly threadSearch?: { readonly settled?: boolean } | undefined },
>(items: ReadonlyArray<T>): T[] {
  return [...items].sort(
    (left, right) =>
      Number(left.threadSearch?.settled ?? false) - Number(right.threadSearch?.settled ?? false),
  );
}
