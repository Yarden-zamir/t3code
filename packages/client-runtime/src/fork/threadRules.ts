/**
 * Fork: matches threads against `ThreadRule`s. Sidebar tabs use it, and so does every other fork
 * list that rules fill, so one rule means the same everywhere.
 */
import {
  isKnownThreadRule,
  type StoredThreadRule,
  type ThreadRule,
  ThreadRuleField,
} from "@t3tools/contracts/sidebarTabs";
import {
  repositoryGroupingDisplayNameOf,
  repositoryGroupingKeyOf,
  repositoryOwnerOf,
  type RepositoryIdentity,
} from "@t3tools/contracts/environment";

import { type M, mSource, msg } from "gt-i18n";

import {
  forkThreadWokeAt,
  terminalThreadRowStatus,
  terminalThreadStatusLabel,
} from "../state/forkTerminalThreads.ts";
import type { EnvironmentThreadShell } from "../state/models.ts";
import { hasUnseenPermissionDenial, hasUnseenRunFailure } from "../state/threadSettled.ts";
import { hasUnseenCompletion, waitsOnlyOnUserAction } from "../state/threadStatus.ts";

/** What the rules read of a thread. */
export type ThreadRuleThread = Pick<
  EnvironmentThreadShell,
  | "environmentId"
  | "id"
  | "projectId"
  | "title"
  | "providerInstanceId"
  | "pendingBackgroundTasks"
  | "hasPendingApprovals"
  | "hasPendingUserInput"
  | "pendingGuestMessageCount"
  | "runtime"
  | "latestRun"
  | "pendingSubagentRequest"
  | "terminal"
  | "lastVisitedAt"
  | "settledOverride"
  | "snoozedUntil"
  | "snoozedAt"
  | "source"
>;

/** The one status that a thread always has. */
export type ThreadRuleStatus =
  | "approval"
  | "input"
  | "working"
  | "waiting"
  | "failed"
  | "limited"
  | "ready";

/** Statuses that a thread can have beside its `ThreadRuleStatus`. */
type ExtraThreadRuleStatus = "action" | "request" | "done";

/**
 * The status that rules compare. It must stay equal to the list status of each client (web
 * `resolveSidebarThreadStatus`, mobile `resolveThreadListStatus`), because a rule value saved
 * on one client must match the same threads on the other.
 */
export function threadRuleStatus(
  thread: Pick<
    EnvironmentThreadShell,
    "hasPendingApprovals" | "hasPendingUserInput" | "pendingSubagentRequest" | "runtime"
  >,
): ThreadRuleStatus {
  if (thread.hasPendingApprovals || thread.pendingSubagentRequest === "approval") return "approval";
  if (thread.hasPendingUserInput || thread.pendingSubagentRequest === "user_input") return "input";
  if (
    thread.runtime !== null &&
    ["preparing", "queued", "starting", "running", "waiting"].includes(thread.runtime.status)
  ) {
    return "working";
  }
  if (thread.runtime?.status === "idle") return "waiting";
  if (thread.runtime?.status === "failed") {
    return thread.runtime.lastErrorClass === "usage_limit" ? "limited" : "failed";
  }
  return "ready";
}

/**
 * A result, a failure or a terminal attention that the user has not opened. The sidebar row and
 * "next unread" use it too, so a tab never lists an unread thread that the command skips.
 */
export function isThreadUnread(
  thread: Parameters<typeof hasUnseenCompletion>[0] &
    Parameters<typeof hasUnseenRunFailure>[0] & {
      readonly terminal?: ThreadRuleThread["terminal"] | undefined;
    },
): boolean {
  const terminal = terminalThreadStatusLabel(thread.terminal, thread.lastVisitedAt);
  return (
    hasUnseenCompletion(thread) ||
    hasUnseenRunFailure(thread) ||
    terminal === "Awaiting Input" ||
    terminal === "Completed" ||
    terminal === "Error"
  );
}

/**
 * `threadRuleStatus` with the terminal of the thread, as the row of the thread shows it. Like on
 * the row, a failed run that the user has seen gives way to newer news of the terminal.
 */
export function threadRuleRowStatus(thread: ThreadRuleThread) {
  const status = threadRuleStatus(thread);
  const label = terminalThreadStatusLabel(thread.terminal, thread.lastVisitedAt);
  const isSeenFailure =
    status === "failed" && thread.latestRun?.status === "failed" && !hasUnseenRunFailure(thread);
  return terminalThreadRowStatus(label !== null && isSeenFailure ? "ready" : status, label);
}

/**
 * Whether the thread has one of the statuses. The extra ones come beside the main status and never
 * in its place, so a rule on "Ready" keeps matching a finished thread that is also "Done". They
 * cost date parsing, so only a rule that names one works it out.
 */
function hasStatus(thread: ThreadRuleThread, values: ThreadRule["values"]): boolean {
  const main = threadRuleRowStatus(thread);
  return values.some((value) => {
    switch (value) {
      case "action":
        return (
          (main === "input" && waitsOnlyOnUserAction(thread)) ||
          (main === "ready" && hasUnseenPermissionDenial(thread))
        );
      case "request":
        return (thread.pendingGuestMessageCount ?? 0) > 0;
      case "done":
        return main === "ready" && isThreadUnread(thread);
      default:
        return value === main;
    }
  });
}

/** The thread came back from a snooze, and the user has not opened it since. */
export function isWoke(thread: ThreadRuleThread, now: string): boolean {
  if (thread.snoozedUntil === null || thread.settledOverride === "settled") return false;
  const wokeAt = forkThreadWokeAt(thread, { now });
  if (wokeAt === null) return false;
  return !thread.lastVisitedAt || Date.parse(thread.lastVisitedAt) < Date.parse(wokeAt);
}

/**
 * Project facts that rules compare, by `environmentId:projectId`. The repository key is the same
 * on every machine, unlike a project id, a path or the sidebar's project grouping, so a project
 * rule in the shared setting matches the same repository everywhere.
 */
interface ThreadRuleProjectFacts {
  /** `repositoryGroupingKeyOf`, such as `github.com/yarden-zamir/t3code`. Null without a remote. */
  readonly repository: string | null;
  readonly repositoryLabel: string | null;
  readonly owner: string | null;
}

/** What rules read beside the thread. `now` decides which snoozed threads are awake. */
export interface ThreadRuleContext {
  readonly projects: ReadonlyMap<string, ThreadRuleProjectFacts>;
  readonly now: string;
}

export function buildThreadRuleContext(
  projects: ReadonlyArray<{
    readonly environmentId: string;
    readonly id: string;
    readonly repositoryIdentity?: RepositoryIdentity | null | undefined;
  }>,
  now: string,
): ThreadRuleContext {
  return {
    now,
    projects: new Map(
      projects.map((project) => {
        const identity = project.repositoryIdentity ?? null;
        return [
          `${project.environmentId}:${project.id}`,
          identity === null
            ? { repository: null, repositoryLabel: null, owner: null }
            : {
                repository: repositoryGroupingKeyOf(identity),
                repositoryLabel: repositoryGroupingDisplayNameOf(identity) ?? null,
                owner: repositoryOwnerOf(identity, "grouping"),
              },
        ] as const;
      }),
    ),
  };
}

const projectFactsOf = (thread: ThreadRuleThread, context: ThreadRuleContext) =>
  context.projects.get(`${thread.environmentId}:${thread.projectId}`);

const yesNo = (value: boolean) => [value ? "yes" : "no"];

/** The values that a thread has for a field. Null stands for "none". */
function threadValues(
  field: Exclude<ThreadRuleField, "title" | "status">,
  thread: ThreadRuleThread,
  context: ThreadRuleContext,
  tabId: string,
): ReadonlyArray<string | null> {
  switch (field) {
    case "tab":
      return [tabId];
    case "project":
      return [projectFactsOf(thread, context)?.repository ?? null];
    case "owner":
      return [projectFactsOf(thread, context)?.owner ?? null];
    case "unread":
      return yesNo(isThreadUnread(thread));
    case "woke":
      return yesNo(isWoke(thread, context.now));
    case "provider":
      return [thread.providerInstanceId];
    case "createdBy":
      return [thread.source.createdBy];
    case "background": {
      const kinds = [...new Set((thread.pendingBackgroundTasks ?? []).map((task) => task.kind))];
      return kinds.length === 0 ? [null] : kinds;
    }
  }
}

/** Whether a thread matches one rule. `tabId` is the sidebar tab that holds the thread. */
export function threadRuleMatches(
  rule: ThreadRule,
  thread: ThreadRuleThread,
  context: ThreadRuleContext,
  tabId: string,
): boolean {
  const hit =
    rule.field === "title"
      ? rule.values.some(
          (value) => value !== null && thread.title.toLowerCase().includes(value.toLowerCase()),
        )
      : rule.field === "status"
        ? hasStatus(thread, rule.values)
        : threadValues(rule.field, thread, context, tabId).some((value) =>
            rule.values.includes(value),
          );
  return rule.operator === "is" ? hit : !hit;
}

/** "Tab is not (no tab)": the rule of an "All" view. */
export const isAnyTabRule = (rule: ThreadRule) =>
  rule.field === "tab" && rule.operator === "is_not" && rule.values.length === 0;

/**
 * Checks or unchecks one value of a field in the rule editor. A field has one rule. Checking a
 * tab in an "any tab" view turns it into "tab is X". Unchecking the last value removes the
 * rule, so no rule is left with no values: "is not (nothing)" would match every thread. A view
 * keeps its tab rule as "any tab", so it does not turn into a tab that takes threads.
 */
export function toggleThreadRuleValue(
  rules: ReadonlyArray<StoredThreadRule>,
  field: ThreadRuleField,
  value: string | null,
  checked: boolean,
): ReadonlyArray<StoredThreadRule> {
  const index = rules.findIndex((rule) => isKnownThreadRule(rule) && rule.field === field);
  const current = index === -1 ? null : rules[index]!;
  if (current === null || !isKnownThreadRule(current)) {
    return checked ? [...rules, { field, operator: "is", values: [value] }] : rules;
  }
  const next: ThreadRule = checked
    ? isAnyTabRule(current)
      ? { field, operator: "is", values: [value] }
      : { ...current, values: [...current.values, value] }
    : { ...current, values: current.values.filter((candidate) => candidate !== value) };
  const kept: ThreadRule | null =
    next.values.length > 0
      ? next
      : field === "tab"
        ? { field, operator: "is_not", values: [] }
        : null;
  return kept === null
    ? rules.filter((_, candidate) => candidate !== index)
    : rules.map((rule, candidate) => (candidate === index ? kept : rule));
}

const FIELD_LABELS: Record<ThreadRuleField, string> = {
  tab: msg("Tab"),
  project: msg("Repository"),
  owner: msg("Owner"),
  status: msg("Status"),
  unread: msg("Unread"),
  woke: msg("Woke up"),
  provider: msg("Provider"),
  createdBy: msg("Created by"),
  background: msg("Background work"),
  title: msg("Title"),
};

/** Rule fields in menu order. */
export const THREAD_RULE_FIELDS = ThreadRuleField.literals;

export const threadRuleFieldLabel = (field: ThreadRuleField, resolve: M = mSource) =>
  resolve(FIELD_LABELS[field]);

const STATUS_LABELS: Record<ThreadRuleStatus | ExtraThreadRuleStatus, string> = {
  approval: msg("Approval"),
  input: msg("Input"),
  action: msg("Action"),
  request: msg("Guest request"),
  working: msg("Working"),
  waiting: msg("Waiting"),
  failed: msg("Failed"),
  limited: msg("Limited"),
  done: msg("Done"),
  ready: msg("Ready"),
};

export const threadRuleStatusLabel = (status: keyof typeof STATUS_LABELS, resolve: M) =>
  resolve(STATUS_LABELS[status]);

const YES_NO_LABELS = { yes: msg("Yes"), no: msg("No") };

const CREATED_BY_LABELS: Record<ThreadRuleThread["source"]["createdBy"], string> = {
  user: msg("You"),
  agent: msg("An agent"),
  system: msg("T3 Code"),
};

type BackgroundKind = NonNullable<ThreadRuleThread["pendingBackgroundTasks"]>[number]["kind"];
const BACKGROUND_LABELS: Record<BackgroundKind, string> = {
  monitor: msg("Monitor or pull request watch"),
  subagent: msg("Subagent"),
  command: msg("Command"),
  background_task: msg("Background task"),
};

export interface ThreadRuleOption {
  readonly value: string | null;
  readonly label: string;
}

const labelOptions = (labels: Readonly<Record<string, string>>, resolve: M): ThreadRuleOption[] =>
  Object.entries(labels).map(([value, label]) => ({ value, label: resolve(label) }));

/**
 * The values a rule of a field can pick. Repositories, owners and providers come from the
 * threads, so the menu lists only values that some thread has. The caller lists the tabs.
 */
export function buildThreadRuleOptions(input: {
  readonly field: Exclude<ThreadRuleField, "title">;
  readonly threads: ReadonlyArray<ThreadRuleThread>;
  readonly context: ThreadRuleContext;
  readonly tabs: ReadonlyArray<ThreadRuleOption>;
  readonly resolve?: M;
}): ReadonlyArray<ThreadRuleOption> {
  const resolve = input.resolve ?? mSource;
  const none = resolve(msg("None"));
  const distinct = (
    optionOf: (thread: ThreadRuleThread) => readonly [string | null, string],
    noneLabel: string,
  ) =>
    [...new Map(input.threads.map(optionOf))]
      .map(([value, label]) => ({ value, label: value === null ? noneLabel : label }))
      .sort((left, right) =>
        left.value === null ? 1 : right.value === null ? -1 : left.label.localeCompare(right.label),
      );
  switch (input.field) {
    case "tab":
      return input.tabs;
    case "project":
      return distinct(
        (thread) => {
          const facts = projectFactsOf(thread, input.context);
          const repository = facts?.repository ?? null;
          return [repository, facts?.repositoryLabel ?? repository ?? ""];
        },
        resolve(msg("No repository")),
      );
    case "owner":
      return distinct(
        (thread) => {
          const owner = projectFactsOf(thread, input.context)?.owner ?? null;
          return [owner, owner ?? ""];
        },
        resolve(msg("No owner")),
      );
    case "status":
      return labelOptions(STATUS_LABELS, resolve);
    case "unread":
    case "woke":
      return labelOptions(YES_NO_LABELS, resolve);
    case "provider":
      return distinct((thread) => [thread.providerInstanceId, thread.providerInstanceId], none);
    case "createdBy":
      return labelOptions(CREATED_BY_LABELS, resolve);
    case "background":
      return [...labelOptions(BACKGROUND_LABELS, resolve), { value: null, label: none }];
  }
}
