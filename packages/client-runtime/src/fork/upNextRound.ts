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
  /** The rules that made the order. Other rules make another one. */
  readonly rules: string;
}

export const NEW_ROUND: UpNextRound = { order: [], cursor: null, rules: "" };

/** Takes in what waits now, and the open thread. */
export function followRound(
  round: UpNextRound,
  now: {
    readonly entries: ReadonlyArray<Pick<UpNextEntry, "key">>;
    /** `asks`: the rules would list it, because it waits for an answer. */
    readonly open: { readonly key: string; readonly asks: boolean } | null;
    /** False once a thread is settled, snoozed, archived or gone: it leaves its place. */
    readonly isListed: (key: string) => boolean;
    readonly rules: string;
  },
): UpNextRound {
  const { open, rules } = now;
  const waiting = now.entries.map(({ key }) => key);
  const isWaiting = new Set(waiting);
  const before = round.rules === rules ? round.order : [];
  const placed = before.filter((key) => isWaiting.has(key) || now.isListed(key));
  let order = placed.length === 0 ? [...waiting] : placed;
  // A new thread goes below the one that the rules put before it.
  const isPlaced = new Set(order);
  waiting.forEach((key, index) => {
    if (isPlaced.has(key)) return;
    order.splice(index === 0 ? 0 : order.indexOf(waiting[index - 1]!) + 1, 0, key);
  });
  if (open !== null && order.includes(open.key)) {
    // Going back up starts a new round, without the threads that no longer wait.
    if (order.indexOf(open.key) < order.indexOf(round.cursor ?? ""))
      order = order.filter((key) => key === open.key || isWaiting.has(key));
    return { order, cursor: open.key, rules };
  }
  // The entries leave the open thread out, so one that asks something joins here.
  if (open?.asks) return { order: [open.key, ...order], cursor: open.key, rules };
  // A thread that was settled leaves the cursor above its place, so the next one stays below it.
  const above = before.slice(0, before.indexOf(round.cursor ?? "") + 1);
  return { order, cursor: above.findLast((key) => order.includes(key)) ?? null, rules };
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

/** Puts a thread where another one is, by hand. */
export function moveInRound(round: UpNextRound, key: string, over: string): UpNextRound {
  const to = round.order.indexOf(over);
  if (to === -1 || !round.order.includes(key)) return round;
  const order = round.order.filter((item) => item !== key);
  order.splice(to, 0, key);
  return { ...round, order };
}
