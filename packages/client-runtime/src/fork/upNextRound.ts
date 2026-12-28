/**
 * Fork: one round through Up next. The list stands still while the user goes through it: a thread
 * keeps its place when it no longer waits, and the next one is below the open one.
 */
import type { UpNextEntry, UpNextThread } from "./upNext.ts";

export interface UpNextRound {
  /** Every thread of the round from top to bottom, also the ones that no longer wait. */
  readonly order: ReadonlyArray<string>;
  /** The last thread of the list that was open. */
  readonly cursor: string | null;
}

export const NEW_ROUND: UpNextRound = { order: [], cursor: null };

/**
 * Takes in what waits now. A new thread goes below the one that the rules put before it, and the
 * open thread joins at the top when it asks something.
 */
export function followRound(
  round: UpNextRound,
  now: {
    readonly entries: ReadonlyArray<Pick<UpNextEntry, "key">>;
    readonly open: Pick<UpNextEntry, "key" | "waitsFor"> | null;
    /** False once a thread is settled, snoozed, archived or gone: it leaves its place. */
    readonly isListed: (key: string) => boolean;
  },
): UpNextRound {
  const waiting = now.entries.map(({ key }) => key);
  const isWaiting = new Set(waiting);
  const order = round.order.filter((key) => isWaiting.has(key) || now.isListed(key));
  const isPlaced = new Set(order);
  waiting.forEach((key, index) => {
    if (isPlaced.has(key)) return;
    order.splice(index === 0 ? 0 : order.indexOf(waiting[index - 1]!) + 1, 0, key);
  });
  const { open } = now;
  if (open !== null && open.waitsFor !== null && !order.includes(open.key)) order.unshift(open.key);
  if (open !== null && order.includes(open.key)) return { order, cursor: open.key };
  // A thread that was settled leaves the cursor above its place, so the next one stays below it.
  const above = round.order.slice(0, round.order.indexOf(round.cursor ?? "") + 1);
  return { order, cursor: above.findLast((key) => order.includes(key)) ?? null };
}

/** What waits, from below the cursor to the end, then from the top. */
export function belowCursor<T extends UpNextThread>(
  { order, cursor }: UpNextRound,
  entries: ReadonlyArray<UpNextEntry<T>>,
): ReadonlyArray<UpNextEntry<T>> {
  const at = cursor === null ? -1 : order.indexOf(cursor);
  const byKey = new Map(entries.map((entry) => [entry.key, entry]));
  return [...order.slice(at + 1), ...order.slice(0, at + 1)].flatMap((key) => byKey.get(key) ?? []);
}

/** Going back up starts a new round, without the threads that no longer wait. */
export function goInRound(
  round: UpNextRound,
  to: string,
  isWaiting: (key: string) => boolean,
): UpNextRound {
  const { order, cursor } = round;
  if (cursor === null || order.indexOf(to) > order.indexOf(cursor)) return round;
  return { order: order.filter((key) => key === to || isWaiting(key)), cursor };
}

/** Puts a thread where another one is, by hand. */
export function moveInRound(round: UpNextRound, key: string, over: string): UpNextRound {
  const to = round.order.indexOf(over);
  if (to === -1 || !round.order.includes(key)) return round;
  const order = round.order.filter((item) => item !== key);
  order.splice(to, 0, key);
  return { ...round, order };
}
