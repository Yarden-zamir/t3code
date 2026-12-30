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
  /** The waiting threads that their pin put first. */
  readonly pinned?: ReadonlySet<string>;
}

export const NEW_ROUND: UpNextRound = { order: [], cursor: null, rules: "" };

/** Takes in what waits now, and the open thread. */
export function followRound(
  round: UpNextRound,
  now: {
    /** In the order of the rules, with the open thread as long as it still needs the user. */
    readonly waiting: ReadonlyArray<string>;
    readonly openKey: string | null;
    /** False once a thread is settled, snoozed, archived or gone: it leaves its place. */
    readonly isListed: (key: string) => boolean;
    readonly rules: string;
    /** What the user put first, in that order. It always stands right below the cursor. */
    readonly picks?: ReadonlySet<string>;
    /** A thread that joins or leaves these moves to its new place, except the open one. */
    readonly pinned?: ReadonlySet<string>;
  },
): UpNextRound {
  const { openKey, rules, pinned = new Set<string>() } = now;
  const isWaiting = new Set(now.waiting);
  const picks = [...(now.picks ?? [])].filter((key) => isWaiting.has(key));
  const isPick = new Set(picks);
  const waiting = now.waiting.filter((key) => !isPick.has(key));
  const before = round.rules === rules ? round.order : [];
  const isRepinned = (key: string) =>
    key !== openKey &&
    key !== round.cursor &&
    isWaiting.has(key) &&
    pinned.has(key) !== (round.pinned?.has(key) ?? false);
  const placed = before.filter(
    (key) => !isPick.has(key) && !isRepinned(key) && (isWaiting.has(key) || now.isListed(key)),
  );
  let order = placed.length === 0 ? [...waiting] : placed;
  // A new thread goes below the one that the rules put before it.
  const isPlaced = new Set(order);
  waiting.forEach((key, index) => {
    if (isPlaced.has(key)) return;
    order.splice(index === 0 ? 0 : order.indexOf(waiting[index - 1]!) + 1, 0, key);
  });
  const withPicks = (cursor: string | null): UpNextRound => {
    const at = cursor === null ? 0 : order.indexOf(cursor) + 1;
    return { order: [...order.slice(0, at), ...picks, ...order.slice(at)], cursor, rules, pinned };
  };
  if (openKey !== null && order.includes(openKey)) {
    // Going back up starts a new round, without the threads that no longer wait. A thread that
    // joins while it is open went nowhere.
    if (before.includes(openKey) && order.indexOf(openKey) < order.indexOf(round.cursor ?? ""))
      order = order.filter((key) => key === openKey || isWaiting.has(key));
    return withPicks(openKey);
  }
  // A thread that was settled leaves the cursor above its place, so the next one stays below it.
  const above = before.slice(0, before.indexOf(round.cursor ?? "") + 1);
  return withPicks(above.findLast((key) => order.includes(key)) ?? null);
}

/**
 * The keys of the round as the next key meets them in a tab: from below the cursor to the end, then
 * from the top. A tab that does not hold the cursor starts at its top.
 */
export function fromCursor(
  { order, cursor }: UpNextRound,
  isInTab: (key: string) => boolean,
): ReadonlyArray<string> {
  const at = cursor === null || !isInTab(cursor) ? -1 : order.indexOf(cursor);
  return [...order.slice(at + 1), ...order.slice(0, at + 1)];
}

/** What waits, in the order of `fromCursor` for the open tab. */
export function belowCursor<T extends UpNextThread>(
  round: UpNextRound,
  entries: ReadonlyArray<UpNextEntry<T>>,
  isInOpenTab: (key: string) => boolean = () => true,
): ReadonlyArray<UpNextEntry<T>> {
  const byKey = new Map(entries.map((entry) => [entry.key, entry]));
  return fromCursor(round, isInOpenTab).flatMap((key) => byKey.get(key) ?? []);
}

/** Puts a thread where another one is, by hand. */
export function moveInRound(round: UpNextRound, key: string, over: string): UpNextRound {
  const to = round.order.indexOf(over);
  if (to === -1 || !round.order.includes(key)) return round;
  const order = round.order.filter((item) => item !== key);
  order.splice(to, 0, key);
  return { ...round, order };
}

/**
 * The picks after the user moved `key` by hand. `below` is what waits, from below the cursor. Above
 * a pick it becomes one, and out of the picks it stops being one. No other pick changes.
 */
export function movePick(
  picks: ReadonlySet<string>,
  below: ReadonlyArray<string>,
  key: string,
): ReadonlySet<string> {
  const at = below.indexOf(key);
  // A card that no longer waits only keeps its place in the sidebar.
  if (at === -1) return picks;
  const others = [...picks].filter((pick) => pick !== key);
  const after = others.findIndex((pick) => below.indexOf(pick) > at);
  if (after !== -1) return new Set([...others.slice(0, after), key, ...others.slice(after)]);
  const isLast = picks.has(key) && (at === 0 || others.includes(below[at - 1] ?? ""));
  return new Set(isLast ? [...others, key] : others);
}
