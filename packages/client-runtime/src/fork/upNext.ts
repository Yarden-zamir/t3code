/**
 * Fork: the Up next list. Each client works it out from the thread shells, the rules and the
 * marks, so it needs no home server. See `docs/fork/features.md`, "Up next".
 */
import type { UpNextMark, UpNextRow, UpNextRules, UpNextTabs } from "@t3tools/contracts/forkUpNext";
import { isKnownThreadRule, type ThreadRule } from "@t3tools/contracts/sidebarTabs";
import * as DateTime from "effect/DateTime";
import { msg } from "gt-i18n";

import type { EnvironmentThreadShell } from "../state/models.ts";
import { resolveListedAncestorThreadRef } from "../state/threadShell.ts";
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

/** A request that a helper thread of the thread waits on. The thread itself is the entry. */
export interface UpNextHelperRequest {
  readonly id: string;
  readonly at: number;
}

/**
 * The latest thing that happened to a thread. `since` is the start of the wait: with several
 * requests it is the oldest one, while `id` names the newest.
 */
interface UpNextEvent {
  readonly id: string;
  readonly since: number;
  /** An approval, a question or a failure. It lifts a thread from the bottom. */
  readonly urgent: boolean;
}

type HelperShell = Pick<
  EnvironmentThreadShell,
  "environmentId" | "id" | "lineage" | "delegatedFrom" | "archivedAt" | "source"
>;

/**
 * The open requests of helper threads, by the key of the listed thread that stands for them. The
 * thread list only rolls up the kind, and a second request of the same kind is news too.
 */
export function upNextHelperRequests(
  threads: ReadonlyArray<HelperShell>,
): ReadonlyMap<string, ReadonlyArray<UpNextHelperRequest>> {
  const byParent = new Map<string, UpNextHelperRequest[]>();
  for (const thread of threads) {
    const request = thread.source.pendingRuntimeRequest;
    if (request === null || request.kind === "auth_refresh") continue;
    const ref = { environmentId: thread.environmentId, threadId: thread.id };
    const parent = resolveListedAncestorThreadRef(ref, threads);
    if (parent === ref) continue;
    const key = `${parent.environmentId}:${parent.threadId}`;
    byParent.set(key, [
      ...(byParent.get(key) ?? []),
      { id: request.id, at: DateTime.toEpochMillis(request.createdAt) },
    ]);
  }
  return byParent;
}

const timeOf = (iso: string | null | undefined) => {
  const time = Date.parse(iso ?? "");
  return Number.isNaN(time) ? 0 : time;
};

/** The user must answer something. The thread stays until they do or leave it for later. */
export const asksUser = (thread: UpNextThread) => {
  const status = threadRuleRowStatus(thread);
  return status === "approval" || status === "input" || (thread.pendingGuestMessageCount ?? 0) > 0;
};

export function upNextEvent(
  thread: UpNextThread,
  helperRequests: ReadonlyArray<UpNextHelperRequest>,
  now: string,
): UpNextEvent {
  const attentionAt = thread.terminal?.attention?.at ?? thread.terminal?.failedAt;
  const asks = asksUser(thread);
  const ownRequest = thread.source.pendingRuntimeRequest;
  // A bell asks too, but it has no request: the time of the bell names it below.
  const hasRequest =
    ownRequest !== null || helperRequests.length > 0 || thread.pendingUserInputAt != null;
  if (asks && (hasRequest || attentionAt == null)) {
    const own = ownRequest;
    const requests = [
      ...(own === null ? [] : [{ id: own.id, at: DateTime.toEpochMillis(own.createdAt) }]),
      ...helperRequests,
    ].sort((left, right) => left.at - right.at);
    const newest = requests.at(-1);
    return {
      id: newest === undefined ? `asks:${thread.pendingUserInputAt ?? ""}` : `request:${newest.id}`,
      since: requests[0]?.at ?? timeOf(thread.pendingUserInputAt),
      urgent: true,
    };
  }
  const status = threadRuleRowStatus(thread);
  const urgent = asks || status === "failed";
  const ended =
    attentionAt == null
      ? {
          id: `run:${thread.latestRun?.runId ?? ""}:${thread.latestRun?.completedAt ?? ""}`,
          since: timeOf(thread.latestRun?.completedAt ?? thread.latestRun?.requestedAt),
          urgent,
        }
      : { id: `terminal:${attentionAt}`, since: timeOf(attentionAt), urgent };
  const wokeAt = forkThreadWokeAt(thread, { now });
  return wokeAt !== null && timeOf(wokeAt) >= ended.since
    ? { id: `woke:${wokeAt}`, since: timeOf(wokeAt), urgent }
    : ended;
}

/**
 * The mark that still counts, or null. A place at the top or the bottom ends when the thread is
 * opened after it, on any device. "Removed" ends with news of the thread, not with a visit.
 */
export function liveUpNextMark(
  mark: UpNextMark | undefined,
  thread: UpNextThread,
  event: UpNextEvent,
): UpNextMark | null {
  if (mark === undefined) return null;
  // A client shows its own mark before the server stamps it.
  const { placedAt } = mark;
  const isAfter = (time: number) => placedAt > 0 && time > placedAt;
  if (isAfter(timeOf(thread.snoozedAt)) || isAfter(timeOf(thread.settledAt))) return null;
  if (mark.place === "removed") return mark.event === event.id ? mark : null;
  return isAfter(thread.opens?.openedAt ?? 0) ? null : mark;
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
  /** Identifies this wait of the thread. "Later" remembers it, so news brings the thread back. */
  readonly wait: string;
  readonly tabId: string;
  /** A rule row lists it, and it is in another tab than the open one. */
  readonly elsewhere: boolean;
}

export interface UpNextInput<T extends UpNextThread = UpNextThread> {
  /** The threads that a list may show: no helper threads, no hidden or offline ones. */
  readonly threads: ReadonlyArray<T>;
  readonly marks: ReadonlyMap<string, UpNextMark>;
  readonly helperRequests: ReadonlyMap<string, ReadonlyArray<UpNextHelperRequest>>;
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
    const event = upNextEvent(thread, input.helperRequests.get(key) ?? [], context.now);
    const mark = liveUpNextMark(stored, thread, event);
    if (mark?.place === "removed") continue;
    const lifted =
      mark?.place === "bottom" && index !== -1 && event.urgent && mark.event !== event.id;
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
      asks: asksUser(thread),
      wait: `${key}|${event.id}`,
      tabId,
      elsewhere: place === null && input.tabs !== "all" && !input.inOpenTab(thread),
    };
    if (place === "top") top.push(entry);
    else if (place === "bottom") bottom.push(entry);
    else ruled.push({ index, entry });
  }
  const byKey = (left: UpNextEntry<T>, right: UpNextEntry<T>) =>
    left.key < right.key ? -1 : left.key > right.key ? 1 : 0;
  const order = (entry: UpNextEntry<T>) => entry.mark?.order ?? 0;
  const byAgent = (entry: UpNextEntry<T>) => (entry.mark?.agent === undefined ? 0 : 1);
  top.sort((a, b) => byAgent(a) - byAgent(b) || order(b) - order(a) || byKey(a, b));
  bottom.sort((a, b) => order(a) - order(b) || byKey(a, b));
  ruled.sort(
    (a, b) =>
      Number(a.entry.elsewhere) - Number(b.entry.elsewhere) ||
      a.index - b.index ||
      a.entry.since - b.entry.since ||
      byKey(a.entry, b.entry),
  );
  return [...top, ...ruled.map(({ entry }) => entry), ...bottom];
}

export interface UpNextView<T extends UpNextThread = UpNextThread> {
  /** The list as it shows, with the next thread first. */
  readonly entries: ReadonlyArray<UpNextEntry<T>>;
  /** Where the next key goes, or null at the end of the list. */
  readonly next: UpNextEntry<T> | null;
  /** Something else would be first by now. The row says "kept next". */
  readonly kept: boolean;
  /** Threads left for later in this round. */
  readonly leftCount: number;
}

/**
 * Keeps the thread that the user already saw as next in the first place, whatever arrives. The
 * waits in `left` were left for later in this round, so they are not next.
 */
export function keepNext<T extends UpNextThread>(
  entries: ReadonlyArray<UpNextEntry<T>>,
  keptKey: string | null,
  left: ReadonlySet<string>,
): UpNextView<T> {
  const open = entries.filter((entry) => !left.has(entry.wait));
  const next = open.find((entry) => entry.key === keptKey) ?? open[0] ?? null;
  const kept = next !== null && next !== open[0];
  return {
    entries: kept ? [next, ...entries.filter((entry) => entry !== next)] : entries,
    next,
    kept,
    leftCount: entries.length - open.length,
  };
}

/** Why the next key stays for one press, and what a second press does. */
export type UpNextStop =
  | { readonly kind: "later" }
  | { readonly kind: "tab"; readonly key: string; readonly tabId: string }
  | { readonly kind: "again"; readonly count: number }
  | { readonly kind: "newThread" };

export type UpNextStep =
  | { readonly kind: "open"; readonly key: string }
  | { readonly kind: "stop"; readonly stop: UpNextStop }
  | { readonly kind: "nothing" };

/** What the next key does with an empty composer. The caller handles text and a loading thread. */
export function upNextStep(input: {
  readonly view: Pick<UpNextView, "next" | "leftCount">;
  readonly tabs: UpNextTabs;
  /** The open thread, or null in a new thread that has no message yet. */
  readonly open: { readonly asks: boolean } | null;
}): UpNextStep {
  const { view, open } = input;
  if (open?.asks) return { kind: "stop", stop: { kind: "later" } };
  if (view.next !== null) {
    return input.tabs === "one" && open !== null && view.next.elsewhere
      ? { kind: "stop", stop: { kind: "tab", key: view.next.key, tabId: view.next.tabId } }
      : { kind: "open", key: view.next.key };
  }
  if (view.leftCount > 0) return { kind: "stop", stop: { kind: "again", count: view.leftCount } };
  return open === null ? { kind: "nothing" } : { kind: "stop", stop: { kind: "newThread" } };
}

/** The pause before a second press counts, so that fast presses never pass a stop. */
const UP_NEXT_SECOND_PRESS_MS = 500;

/** Whether this press confirms the stop that `lastPressAt` reached, both in milliseconds. */
export const confirmsUpNextStop = (lastPressAt: number | null, now: number) =>
  lastPressAt !== null && now - lastPressAt >= UP_NEXT_SECOND_PRESS_MS;
