/**
 * Fork: the Up next list. Each client works it out from the thread shells, the rules and the
 * marks, so it needs no home server. See `docs/fork/features.md`, "Up next".
 */
import {
  isUpNextPlaceOver,
  type UpNextMark,
  type UpNextRow,
  type UpNextRules,
  type UpNextTabs,
} from "@t3tools/contracts/forkUpNext";
import { canonicalJsonDigest } from "@t3tools/contracts/canonicalDigest";
import { isKnownThreadRule, type ThreadRule } from "@t3tools/contracts/sidebarTabs";
import * as DateTime from "effect/DateTime";
import { msg } from "gt-i18n";

import type { EnvironmentThreadShell } from "../state/models.ts";
import { forkEffectiveSnoozed, forkThreadWokeAt } from "../state/forkTerminalThreads.ts";
import {
  threadRuleMatches,
  threadRuleRowStatus,
  type ThreadRuleContext,
  type ThreadRuleThread,
} from "./threadRules.ts";

export type UpNextThread = ThreadRuleThread &
  Pick<EnvironmentThreadShell, "archivedAt" | "settledAt" | "pendingUserInputAt" | "opens">;

const is = (field: ThreadRule["field"], ...values: string[]): ThreadRule => ({
  field,
  operator: "is",
  values,
});

/** The rows without any setup. The names are source text; the client translates them by id. */
export const DEFAULT_UP_NEXT_ROWS: ReadonlyArray<UpNextRow> = [
  {
    id: "answer",
    name: msg("Needs an answer"),
    on: true,
    rules: [is("status", "approval", "input", "action", "request")],
  },
  { id: "woke", name: msg("Woke up from snooze"), on: true, rules: [is("woke", "yes")] },
  {
    id: "failed",
    name: msg("Failed"),
    on: true,
    rules: [is("status", "failed"), is("unread", "yes")],
  },
  { id: "done", name: msg("Done"), on: true, rules: [is("status", "done")] },
  {
    id: "limited",
    name: msg("Usage limit"),
    on: true,
    rules: [is("status", "limited"), is("unread", "yes")],
  },
];

export const upNextThreadKey = (thread: { readonly environmentId: string; readonly id: string }) =>
  `${thread.environmentId}:${thread.id}`;

/**
 * The latest thing that happened to a thread. `since` is the start of the wait: with several
 * requests it is the oldest one, while `id` names all of them.
 */
interface UpNextEvent {
  readonly id: string;
  readonly since: number;
  /** An approval, a question or a failure. It lifts a thread from the bottom. */
  readonly urgent: boolean;
  /** The user must answer something. The thread stays until they do or leave it for later. */
  readonly asks: boolean;
}

type RequestingThread = { readonly source: Pick<UpNextThread["source"], "pendingRuntimeRequest"> };

/** What a loaded transcript says about one request. It also knows the ones that were answered. */
export interface UpNextLiveRequest {
  readonly id: string;
  /** Epoch milliseconds. */
  readonly at: number;
  readonly isOpen: boolean;
}

export interface UpNextRequest {
  readonly id: string;
  /** Epoch milliseconds, or null when the thread list does not say it. */
  readonly at: number | null;
}

const REQUESTS = "requests:";
// Marks keep request ids, and settings go to every client whole. A part of an id is not unique.
const shortId = (id: string) => canonicalJsonDigest(id);

/**
 * Every request that is open in a thread: its own, those of its helper threads, and messages of a
 * guest. The thread list names only the newest request of each thread. `live` is what the loaded
 * transcripts of the open thread show: either side can know a request first, and an answered one
 * is closed as soon as a transcript shows it.
 */
export function openRequests(
  thread: UpNextThread,
  helpers: ReadonlyArray<RequestingThread>,
  live: ReadonlyArray<UpNextLiveRequest> = [],
): ReadonlyArray<UpNextRequest> {
  const requests = new Map<string, UpNextRequest>();
  const add = (id: string, at: number | null) => requests.set(shortId(id), { id: shortId(id), at });
  const closed = new Set(live.flatMap(({ id, isOpen }) => (isOpen ? [] : [id])));
  const own = thread.source.pendingRuntimeRequest;
  const listed = [
    ...(thread.hasPendingApprovals || thread.hasPendingUserInput ? [own] : []),
    ...helpers.map(({ source }) => source.pendingRuntimeRequest),
  ];
  for (const request of listed) {
    if (request != null && !closed.has(request.id)) {
      add(request.id, DateTime.toEpochMillis(request.createdAt));
    }
  }
  // A wait on something that only the user can do has no request.
  if (thread.hasPendingUserInput && own?.kind !== "user_input") {
    add(`action:${thread.pendingUserInputAt}`, timeOf(thread.pendingUserInputAt));
  }
  if (thread.pendingSubagentRequest != null && helpers.length === 0) add("helper", null);
  // The list only counts these. Their ids are known while the thread is open.
  for (let n = 1; n <= (thread.pendingGuestMessageCount ?? 0); n += 1) add(`guest:${n}`, null);
  for (const { id, at, isOpen } of live) if (isOpen) add(id, at);
  return [...requests.values()];
}

/** Whether `now` is news after `before`. An answered request is none, a new one is. */
export function isUpNextNews(now: string, before: string): boolean {
  if (!now.startsWith(REQUESTS) || !before.startsWith(REQUESTS)) return now !== before;
  const known = new Set(before.slice(REQUESTS.length).split(","));
  return now
    .slice(REQUESTS.length)
    .split(",")
    .some((id) => !known.has(id));
}

const timeOf = (iso: string | null | undefined) => {
  const time = Date.parse(iso ?? "");
  return Number.isNaN(time) ? 0 : time;
};

/** `helpers` are the helper threads that ask through this thread. For `live` see `openRequests`. */
export function upNextEvent(
  thread: UpNextThread,
  helpers: ReadonlyArray<RequestingThread>,
  now: string,
  live?: ReadonlyArray<UpNextLiveRequest>,
): UpNextEvent {
  const requests = openRequests(thread, helpers, live);
  const { latestRunQuiet, lastResultAt } = thread.source;
  // A scheduled check that said nothing is no news, so the result before it keeps its place.
  const resultAt =
    latestRunQuiet === true && lastResultAt != null
      ? DateTime.toEpochMillis(lastResultAt)
      : timeOf(thread.latestRun?.completedAt ?? thread.latestRun?.requestedAt);
  // A bell asks too, without a request: its time names it.
  const attentionAt = thread.terminal?.attention?.at ?? thread.terminal?.failedAt;
  const since = attentionAt == null ? resultAt : timeOf(attentionAt);
  const wokeAt = timeOf(forkThreadWokeAt(thread, { now }));
  if (requests.length > 0) {
    const times = requests.flatMap(({ at }) => at ?? []);
    const ids = requests.map(({ id }) => id).sort();
    return {
      id: `${REQUESTS}${ids.join(",")}`,
      since: times.length > 0 ? Math.min(...times) : since,
      urgent: true,
      asks: true,
    };
  }
  const isListed =
    thread.hasPendingApprovals ||
    thread.hasPendingUserInput ||
    thread.pendingSubagentRequest != null;
  const status = threadRuleRowStatus(thread);
  const asks = !isListed && (status === "approval" || status === "input");
  const urgent = asks || status === "failed";
  return wokeAt >= since && wokeAt > 0
    ? { id: `woke:${wokeAt}`, since: wokeAt, urgent, asks }
    : { id: `ended:${since}`, since, urgent, asks };
}

/** The mark that still counts, or null. "Removed" ends with news of the thread, not with a visit. */
function liveMark(
  mark: UpNextMark | undefined,
  thread: UpNextThread,
  event: UpNextEvent,
): UpNextMark | null {
  if (mark === undefined) return null;
  const parkedAt = Math.max(timeOf(thread.snoozedAt), timeOf(thread.settledAt));
  if (isUpNextPlaceOver(mark, { openedAt: thread.opens?.openedAt ?? 0, parkedAt })) return null;
  return mark.place === "removed" && isUpNextNews(event.id, mark.event) ? null : mark;
}

export interface UpNextEntry<T extends UpNextThread = UpNextThread> {
  readonly key: string;
  readonly thread: T;
  /** The place by hand, or null when a rule row lists the thread. */
  readonly place: "top" | "bottom" | null;
  readonly row: UpNextRow | null;
  readonly mark: UpNextMark | null;
  readonly since: number;
  readonly asks: boolean;
  /** The id of its event. "Later" remembers it, so news brings the thread back. */
  readonly event: string;
  readonly tabId: string;
  /** A rule row lists it, and it is in another tab than the open one. */
  readonly elsewhere: boolean;
}

export interface UpNextInput<T extends UpNextThread = UpNextThread> {
  /** The threads that a list may show: no helper threads, no hidden or offline ones. */
  readonly threads: ReadonlyArray<T>;
  readonly marks: ReadonlyMap<string, UpNextMark>;
  /** The helper threads that ask through a thread, by the key of that thread. */
  readonly helpers: ReadonlyMap<string, ReadonlyArray<RequestingThread>>;
  readonly rules: UpNextRules;
  readonly context: ThreadRuleContext;
  readonly tabs: UpNextTabs;
  /** Whether the open sidebar tab shows the thread. Always true without tabs. */
  readonly inOpenTab: (thread: T) => boolean;
  readonly tabIdOf: (thread: T) => string;
  readonly openThreadKey: string | null;
}

const knownRules = (rules: UpNextRow["rules"]) => rules.filter(isKnownThreadRule);

/** A row with a rule from a newer version matches nothing: skipping the rule would widen the row. */
const usableRules = (rules: UpNextRow["rules"]) => {
  const known = knownRules(rules);
  return known.length === rules.length && known.length > 0 ? known : null;
};

/** The list in order, without the open thread. `keepNext` then puts the kept thread first. */
export function buildUpNext<T extends UpNextThread>(
  input: UpNextInput<T>,
): ReadonlyArray<UpNextEntry<T>> {
  const { context } = input;
  const rows = (input.rules.rows ?? DEFAULT_UP_NEXT_ROWS).flatMap((row) => {
    const rules = row.on ? usableRules(row.rules) : null;
    return rules === null ? [] : [{ row, rules }];
  });
  const leaveOut = usableRules(input.rules.leaveOut);
  const top: UpNextEntry<T>[] = [];
  const bottom: UpNextEntry<T>[] = [];
  const ruled: { readonly index: number; readonly entry: UpNextEntry<T> }[] = [];
  for (const thread of input.threads) {
    const key = upNextThreadKey(thread);
    if (key === input.openThreadKey || thread.archivedAt !== null) continue;
    if (thread.settledOverride === "settled") continue;
    if (forkEffectiveSnoozed(thread, { now: context.now })) continue;
    const tabId = input.tabIdOf(thread);
    const matches = (rules: ReadonlyArray<ThreadRule>) =>
      rules.every((rule) => threadRuleMatches(rule, thread, context, tabId));
    const index =
      leaveOut !== null && matches(leaveOut) ? -1 : rows.findIndex(({ rules }) => matches(rules));
    const stored = input.marks.get(key);
    // Most threads are in no row and have no mark, so they stop here.
    if (index === -1 && stored === undefined) continue;
    const event = upNextEvent(thread, input.helpers.get(key) ?? [], context.now);
    const mark = liveMark(stored, thread, event);
    if (mark?.place === "removed") continue;
    const lifted =
      mark?.place === "bottom" &&
      index !== -1 &&
      event.urgent &&
      isUpNextNews(event.id, mark.event);
    const place =
      mark?.place === "top" ? "top" : mark?.place === "bottom" && !lifted ? "bottom" : null;
    if (place === null && index === -1) continue;
    const entry: UpNextEntry<T> = {
      key,
      thread,
      place,
      row: index === -1 ? null : rows[index]!.row,
      mark,
      since: event.since,
      asks: event.asks,
      event: event.id,
      tabId,
      elsewhere: place === null && input.tabs !== "all" && !input.inOpenTab(thread),
    };
    if (place === "top") top.push(entry);
    else if (place === "bottom") bottom.push(entry);
    else ruled.push({ index, entry });
  }
  const byKey = (left: UpNextEntry<T>, right: UpNextEntry<T>) =>
    left.key < right.key ? -1 : left.key > right.key ? 1 : 0;
  const placedAt = (entry: UpNextEntry<T>) => entry.mark?.placedAt ?? 0;
  const byAgent = (entry: UpNextEntry<T>) => (entry.mark?.agent === undefined ? 0 : 1);
  top.sort((a, b) => byAgent(a) - byAgent(b) || placedAt(b) - placedAt(a) || byKey(a, b));
  bottom.sort((a, b) => placedAt(a) - placedAt(b) || byKey(a, b));
  ruled.sort(
    (a, b) =>
      Number(a.entry.elsewhere) - Number(b.entry.elsewhere) ||
      a.index - b.index ||
      a.entry.since - b.entry.since ||
      byKey(a.entry, b.entry),
  );
  return [...top, ...ruled.map(({ entry }) => entry), ...bottom];
}

/** What was left for later in this round: the event of each thread by its key. */
export type UpNextLeft = ReadonlyMap<string, string>;

export interface UpNextView<T extends UpNextThread = UpNextThread> {
  /** The list as it shows, with the next thread first. */
  readonly entries: ReadonlyArray<UpNextEntry<T>>;
  /** The next thread, or null at the end of the list. */
  readonly next: UpNextEntry<T> | null;
  /** Something else would be first by now. The row says "kept next". */
  readonly kept: boolean;
  /** Threads left for later in this round. */
  readonly leftCount: number;
}

export const isLeftForLater = (entry: Pick<UpNextEntry, "key" | "event">, left: UpNextLeft) => {
  const event = left.get(entry.key);
  return event !== undefined && !isUpNextNews(entry.event, event);
};

/** Keeps the thread that the user already saw as next in the first place, whatever arrives. */
export function keepNext<T extends UpNextThread>(
  entries: ReadonlyArray<UpNextEntry<T>>,
  keptKey: string | null,
  left: UpNextLeft,
): UpNextView<T> {
  const open = entries.filter((entry) => !isLeftForLater(entry, left));
  const next = open.find((entry) => entry.key === keptKey) ?? open[0] ?? null;
  const kept = next !== null && next !== open[0];
  return {
    entries: kept ? [next, ...entries.filter((entry) => entry !== next)] : entries,
    next,
    kept,
    leftCount: entries.length - open.length,
  };
}

/**
 * Why the user goes on from the open thread. Every key, click and menu names its reason, and the
 * thread or new thread of the main window that it came from. A side chat is never that.
 */
export type UpNextReason = { readonly from: string | null } & (
  | /** The next key with nothing to send, or a click on the line. `confirms`: the second press. */
    { readonly kind: "press"; readonly confirms: boolean }
  /** The next key sent a message, or the answer to the request `answers`, and it arrived. */
  | { readonly kind: "sent"; readonly answers: string | null }
  /** The open thread was settled or snoozed, together with these threads. */
  | { readonly kind: "parked"; readonly keys: ReadonlySet<string> }
  /** "Later" for this thread, as its button showed it. */
  | { readonly kind: "later"; readonly key: string }
);

/** Why the key stays, and what a second press does. */
export type UpNextStop =
  | { readonly kind: "later" }
  | { readonly kind: "tab"; readonly key: string; readonly tabId: string }
  | { readonly kind: "again" }
  | { readonly kind: "newThread" };

export interface UpNextMove {
  readonly to:
    | { readonly kind: "thread"; readonly key: string }
    | { readonly kind: "newThread" }
    | { readonly kind: "stay"; readonly stop: UpNextStop | null };
  /** What is left for later after it. The open thread is new in it when it was left. */
  readonly left: UpNextLeft;
}

/** The one place that decides where the user goes from the open thread. */
export function upNextMove(
  reason: UpNextReason,
  state: {
    readonly view: UpNextView;
    readonly left: UpNextLeft;
    readonly tabs: UpNextTabs;
    /** What the main window shows: the key of a thread, also a helper thread, or a draft. */
    readonly routeKey: string | null;
    /** The open thread. Null in a new thread that has no message yet. */
    readonly open: Pick<UpNextEntry, "key" | "event" | "asks"> | null;
  },
): UpNextMove {
  const { open, view, tabs } = state;
  const stay = (stop: UpNextStop | null): UpNextMove => ({
    to: { kind: "stay", stop },
    left: state.left,
  });
  if (reason.from !== state.routeKey) return stay(null);
  const confirms = reason.kind === "press" && reason.confirms;
  // Left on this visit, so the key does not ask about it again.
  const asks = open?.asks === true && !isLeftForLater(open, state.left);
  if (reason.kind === "press" && asks && !confirms) return stay({ kind: "later" });
  if (reason.kind === "later" && open?.key !== reason.key) return stay(null);
  // The message did not answer this, so the user must see it.
  const answers = reason.kind === "sent" && reason.answers !== null ? shortId(reason.answers) : "";
  if (reason.kind === "sent" && asks && isUpNextNews(open.event, `${REQUESTS}${answers}`)) {
    return stay(null);
  }
  const leaves = open !== null && (reason.kind === "later" || (confirms && asks));
  const left = leaves ? new Map(state.left).set(open.key, open.event) : state.left;
  const parked = reason.kind === "parked" ? reason.keys : null;
  const entries = view.entries.filter(({ key }) => parked?.has(key) !== true);
  const { next, leftCount } = keepNext(entries, view.next?.key ?? null, left);
  const wasSent = reason.kind === "sent";
  if (next !== null) {
    const isBorder = tabs === "one" && open !== null && next.elsewhere;
    return isBorder && (wasSent || (reason.kind === "press" && !confirms))
      ? stay({ kind: "tab", key: next.key, tabId: next.tabId })
      : { to: { kind: "thread", key: next.key }, left };
  }
  if (parked !== null) return { to: { kind: "newThread" }, left };
  if (wasSent) return stay(null);
  if (leftCount > 0) {
    return confirms && !leaves
      ? { to: { kind: "thread", key: entries[0]!.key }, left: new Map() }
      : { to: { kind: "stay", stop: { kind: "again" } }, left };
  }
  if (open === null) return stay(null);
  return confirms && !leaves
    ? { to: { kind: "newThread" }, left }
    : { to: { kind: "stay", stop: { kind: "newThread" } }, left };
}

/** The pause before a second press counts, so that fast presses never pass a stop. */
export const UP_NEXT_SECOND_PRESS_MS = 500;
