/**
 * Fork: the Up next list. Each client works it out from the thread shells and the rules, so
 * it needs no home server. See `docs/fork/features.md`, "Up next".
 */
import { type UpNextRow, type UpNextRules, type UpNextTabs } from "@t3tools/contracts/forkUpNext";
import { isKnownThreadRule, type ThreadRule } from "@t3tools/contracts/sidebarTabs";
import * as DateTime from "effect/DateTime";
import { msg } from "gt-i18n";

import type { EnvironmentConnectionPhase } from "../connection/presentation.ts";
import type { EnvironmentThreadShell } from "../state/models.ts";
import {
  forkEffectiveSnoozed,
  forkPartitionThreadList,
  forkThreadIsWorking,
  forkThreadWokeAt,
} from "../state/forkTerminalThreads.ts";
import {
  type LiveRequest,
  type OpenRequestKind,
  openRequests,
  requestDigest,
  strongestRequestKind,
} from "./openRequests.ts";
import {
  threadRuleMatches,
  threadRuleRowStatus,
  type ThreadRuleContext,
  type ThreadRuleThread,
} from "./threadRules.ts";

export type UpNextThread = ThreadRuleThread &
  Pick<EnvironmentThreadShell, "archivedAt" | "pendingUserInputAt" | "pinnedAt" | "remoteWorking">;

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

/** Without "read", a thread is the turn of the user until they answer, settle or snooze it. */
const TURN_ROW: UpNextRow = { id: "turn", name: msg("Your turn"), on: true, rules: [] };

/** The visit of a thread that nobody opened yet. */
export const NEVER_VISITED = "1970-01-01T00:00:00.000Z";

/**
 * Whether a look at the thread changes nothing, because only a decision ends the turn of the user.
 * A pinned thread is never settled, so a look still ends its news.
 */
export const outlastsVisits = (thread: { readonly pinnedAt?: string | null | undefined }) =>
  thread.pinnedAt == null;

/** After the rows of the rules: a message that the user began waits for them to send or discard it. */
const DRAFT_ROW: UpNextRow = { id: "draft", name: msg("Unsent draft"), on: true, rules: [] };

export const upNextThreadKey = (thread: { readonly environmentId: string; readonly id: string }) =>
  `${thread.environmentId}:${thread.id}`;

/**
 * The latest thing that happened to a thread. `since` is the start of the wait: with several
 * requests it is the oldest one, while `id` names all of them.
 */
interface UpNextEvent {
  readonly id: string;
  readonly since: number;
  /** What the user must answer. */
  readonly waitsFor: OpenRequestKind | null;
}

const REQUESTS = "requests:";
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
  helpers: ReadonlyArray<UpNextThread>,
  now: string,
  live?: ReadonlyArray<LiveRequest>,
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
    const ids = requests.map(({ id }) => requestDigest(id)).sort();
    return {
      id: `${REQUESTS}${ids.join(",")}`,
      since: times.length > 0 ? Math.min(...times) : since,
      waitsFor: strongestRequestKind(requests),
    };
  }
  const isListed =
    thread.hasPendingApprovals ||
    thread.hasPendingUserInput ||
    thread.pendingSubagentRequest != null;
  const status = threadRuleRowStatus(thread);
  const asks = !isListed && (status === "approval" || status === "input");
  const waitsFor = asks ? ("input" as const) : null;
  return wokeAt >= since && wokeAt > 0
    ? { id: `woke:${wokeAt}`, since: wokeAt, waitsFor }
    : { id: `ended:${since}`, since, waitsFor };
}

export interface UpNextEntry<T extends UpNextThread = UpNextThread> {
  readonly key: string;
  readonly thread: T;
  /** Null when the user added it from a notification and no row matches. */
  readonly row: UpNextRow | null;
  readonly queued: boolean;
  readonly since: number;
  readonly waitsFor: OpenRequestKind | null;
  /** The id of its event. */
  readonly event: string;
  readonly tabId: string;
  readonly inOpenTab: boolean;
  /** It comes after the open tab, because it is in another one. */
  readonly elsewhere: boolean;
}

export interface UpNextInput<T extends UpNextThread = UpNextThread> {
  /** The threads that a list may show: no helper threads, no hidden or offline ones. */
  readonly threads: ReadonlyArray<T>;
  /** The helper threads that ask through a thread, by the key of that thread. */
  readonly helpers: ReadonlyMap<string, ReadonlyArray<UpNextThread>>;
  /** The threads with an unsent message on this device, by key. No rule leaves them out. */
  readonly drafts: ReadonlySet<string>;
  /** Explicit picks in this window, the newest first. They survive the row filters until opened. */
  readonly queued?: ReadonlySet<string>;
  /** Reading a thread does not end its wait. See `outlastsVisits`. */
  readonly ignoresRead: boolean;
  /** Pinned threads come before all others of their tab. */
  readonly pinnedFirst: boolean;
  readonly rules: UpNextRules;
  readonly context: ThreadRuleContext;
  readonly tabs: UpNextTabs;
  /** Whether the open sidebar tab shows the thread. Always true without tabs. */
  readonly inOpenTab: (thread: T) => boolean;
  readonly tabIdOf: (thread: T) => string;
}

const knownRules = (rules: UpNextRow["rules"]) => rules.filter(isKnownThreadRule);

/** A row with a rule from a newer version matches nothing: skipping the rule would widen the row. */
const usableRules = (rules: UpNextRow["rules"]) => {
  const known = knownRules(rules);
  return known.length === rules.length && known.length > 0 ? known : null;
};

/** The threads that want the user, in the order of the rules. */
export function buildUpNext<T extends UpNextThread>(
  input: UpNextInput<T>,
): ReadonlyArray<UpNextEntry<T>> {
  const { context } = input;
  const rows = (input.rules.rows ?? DEFAULT_UP_NEXT_ROWS).flatMap((row) => {
    const rules = usableRules(row.rules);
    return rules === null ? [] : [{ row, rules }];
  });
  const leaveOut = usableRules(input.rules.leaveOut);
  const found: { readonly index: number; readonly entry: UpNextEntry<T> }[] = [];
  for (const thread of input.threads) {
    const key = upNextThreadKey(thread);
    if (thread.archivedAt !== null) continue;
    if (thread.settledOverride === "settled") continue;
    if (forkEffectiveSnoozed(thread, { now: context.now })) continue;
    const tabId = input.tabIdOf(thread);
    const isTurn = input.ignoresRead && outlastsVisits(thread);
    const ruled = isTurn ? { ...thread, lastVisitedAt: NEVER_VISITED } : thread;
    const matches = (rules: ReadonlyArray<ThreadRule>) =>
      rules.every((rule) => threadRuleMatches(rule, ruled, context, tabId));
    const event = upNextEvent(thread, input.helpers.get(key) ?? [], context.now);
    // While an agent works it is not the turn of the user, unless it asks something.
    const isBusy =
      input.ignoresRead &&
      event.waitsFor === null &&
      (thread.remoteWorking === true ||
        ["working", "waiting"].includes(threadRuleRowStatus(thread)));
    const isOut = isBusy || (leaveOut !== null && matches(leaveOut));
    // Without "read" the first row that matches decides, so one that is off keeps its threads out.
    const matched = isOut
      ? -1
      : rows.findIndex(({ row, rules }) => (row.on || isTurn) && matches(rules));
    const isOff = matched !== -1 && !rows[matched]!.row.on;
    const ruledBy = isOff ? -1 : matched;
    const queued = input.queued?.has(key) === true;
    const isYours = isTurn && !isOut && !isOff;
    if (ruledBy === -1 && !input.drafts.has(key) && !queued && !isYours) continue;
    const index = ruledBy === -1 ? rows.length : ruledBy;
    const inOpenTab = input.inOpenTab(thread);
    const entry: UpNextEntry<T> = {
      key,
      thread,
      row: rows[index]?.row ?? (input.drafts.has(key) ? DRAFT_ROW : isYours ? TURN_ROW : null),
      queued,
      since: event.since,
      waitsFor: event.waitsFor,
      event: event.id,
      tabId,
      inOpenTab,
      elsewhere: input.tabs !== "all" && !inOpenTab,
    };
    found.push({ index, entry });
  }
  const isFirst = ({ thread }: UpNextEntry) => input.pinnedFirst && thread.pinnedAt != null;
  found.sort(
    (a, b) =>
      Number(a.entry.elsewhere) - Number(b.entry.elsewhere) ||
      Number(isFirst(b.entry)) - Number(isFirst(a.entry)) ||
      a.index - b.index ||
      a.entry.since - b.entry.since ||
      (a.entry.key < b.entry.key ? -1 : a.entry.key > b.entry.key ? 1 : 0),
  );
  return found.map(({ entry }) => entry);
}

/** A pick of the user comes first, also from another tab. Then comes the open tab. */
export const nextOf = <T extends UpNextThread>(entries: ReadonlyArray<UpNextEntry<T>>) =>
  entries.find((entry) => entry.queued) ??
  entries.find((entry) => !entry.elsewhere) ??
  entries[0] ??
  null;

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
  | { readonly kind: "tab"; readonly key: string; readonly tabId: string }
  | { readonly kind: "newThread" };

export type UpNextMove =
  | { readonly kind: "thread"; readonly key: string }
  | { readonly kind: "newThread" }
  | { readonly kind: "stay"; readonly stop: UpNextStop | null };

/**
 * Whether the window knows what the open thread asks. While its machine connects, that can still
 * come, so the key waits. A machine that is away must not hold the user.
 */
export const isOpenThreadKnown = (thread: {
  readonly isListed: boolean;
  /** Its transcript is there. */
  readonly isLoaded: boolean;
  readonly phase: EnvironmentConnectionPhase | null;
}) =>
  (thread.isListed && thread.isLoaded) ||
  (thread.phase !== "connected" && thread.phase !== "connecting");

/** The one place that decides where the user goes from the open thread. */
export function upNextMove(
  reason: UpNextReason,
  state: {
    /** What wants the user, from below the open thread around to it. See `followRound`. */
    readonly entries: ReadonlyArray<UpNextEntry>;
    readonly tabs: UpNextTabs;
    /** What the main window shows: the key of a thread, also a helper thread, or a draft. */
    readonly routeKey: string | null;
    /** False while the thread of the route, or what it asks, still loads. */
    readonly isKnown: boolean;
    /** The open thread. Null in a new thread that has no message yet. */
    readonly open: Pick<UpNextEntry, "key" | "event" | "waitsFor"> | null;
  },
): UpNextMove {
  const { open } = state;
  const stay = (stop: UpNextStop | null): UpNextMove => ({ kind: "stay", stop });
  if (reason.from !== state.routeKey) return stay(null);
  // Something can be open in it. Settling it, snoozing it and "Later" are the user's own decision.
  if (!state.isKnown && (reason.kind === "press" || reason.kind === "sent")) return stay(null);
  if (reason.kind === "later" && open?.key !== reason.key) return stay(null);
  const wasSent = reason.kind === "sent";
  // The message did not answer this, so the user must see it.
  if (wasSent && open !== null && open.waitsFor !== null) {
    const answers = reason.answers === null ? "" : requestDigest(reason.answers);
    if (isUpNextNews(open.event, `${REQUESTS}${answers}`)) return stay(null);
  }
  const confirms = reason.kind === "press" && reason.confirms;
  const parked = reason.kind === "parked" ? reason.keys : null;
  const next = nextOf(state.entries.filter(({ key }) => parked?.has(key) !== true));
  if (next !== null) {
    const isBorder = state.tabs === "one" && open !== null && next.elsewhere;
    return isBorder && (wasSent || (reason.kind === "press" && !confirms))
      ? stay({ kind: "tab", key: next.key, tabId: next.tabId })
      : { kind: "thread", key: next.key };
  }
  if (parked !== null) return { kind: "newThread" };
  if (wasSent || open === null) return stay(null);
  return confirms ? { kind: "newThread" } : stay({ kind: "newThread" });
}

/** The pause before a second press counts, so that fast presses never pass a stop. */
export const UP_NEXT_SECOND_PRESS_MS = 500;

/**
 * The threads that are not in the list, in the groups below it. A thread that works is in Working
 * or Waiting, also when it is pinned or in a thread group, which the other lists keep in place.
 */
export function groupOutsideUpNext<T extends EnvironmentThreadShell>(
  threads: ReadonlyArray<T>,
  now: string,
) {
  const parts = forkPartitionThreadList({
    threads,
    now,
    workingShelfEnabled: true,
    overrideThread: (thread) =>
      thread.settledOverride !== "settled" &&
      !forkEffectiveSnoozed(thread, { now }) &&
      forkThreadIsWorking(thread)
        ? { thread, section: "working" }
        : null,
  });
  const pinnedFirst = (group: ReadonlyArray<T>) => [
    ...group.filter((thread) => thread.pinnedAt != null),
    ...group.filter((thread) => thread.pinnedAt == null),
  ];
  // A pinned member takes its whole thread group to the pinned ones, but no group shows here.
  const idle = [...parts.pinnedThreads, ...parts.activeThreads];
  return {
    pinned: idle.filter((thread) => thread.pinnedAt != null),
    quiet: idle.filter((thread) => thread.pinnedAt == null),
    working: pinnedFirst(parts.workingThreads),
    waiting: pinnedFirst(parts.waitingThreads),
    snoozed: parts.snoozedThreads,
    settled: parts.settledThreads,
  };
}
