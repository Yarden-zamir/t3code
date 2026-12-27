/**
 * Fork: sidebar tabs above the sidebar list. A thread lives in one tab: the tab that the user
 * assigned it to, else the first tab whose rules match it, else the default tab. A tab with a
 * `tab` rule is a view: it shows the threads of other tabs and holds none itself, so a user can
 * build an "All" tab.
 */
import type { SidebarTab, SidebarTabs } from "@t3tools/contracts/sidebarTabs";
import { isKnownThreadRule, type ThreadRule } from "@t3tools/contracts/sidebarTabs";

import {
  isThreadUnread,
  threadRuleMatches,
  threadRuleRowStatus,
  type ThreadRuleContext,
  type ThreadRuleOption,
  type ThreadRuleStatus,
  type ThreadRuleThread,
} from "../fork/threadRules.ts";

export const DEFAULT_SIDEBAR_TAB_ID = "default";
export const DEFAULT_SIDEBAR_TAB_NAME = "Threads";

/** The name of the first tab: the user's name for it, or "Threads". */
export const sidebarDefaultTabName = (settings: Pick<SidebarTabs, "defaultTab">) =>
  settings.defaultTab.name ?? DEFAULT_SIDEBAR_TAB_NAME;

/** Whether the first tab shows every thread, not only the threads in no tab. */
const defaultTabShowsAll = (settings: Pick<SidebarTabs, "defaultTab">) =>
  settings.defaultTab.show === "all";

/** The status that a tab shows: the most urgent thread status, with unread and woke threads. */
export type SidebarTabStatusKind =
  | "approval"
  | "done"
  | "failed"
  | "limited"
  | "input"
  | "waiting"
  | "woke"
  | "working";

export const sidebarTabThreadKey = (thread: Pick<ThreadRuleThread, "environmentId" | "id">) =>
  `${thread.environmentId}:${thread.id}`;

/** The rules this version knows. A rule from a newer version is skipped. */
const knownSidebarTabRules = (tab: Pick<SidebarTab, "rules">) =>
  tab.rules.filter(isKnownThreadRule);

const isSidebarTabView = (tab: Pick<SidebarTab, "rules">) =>
  knownSidebarTabRules(tab).some((rule) => rule.field === "tab");

interface CompiledSidebarTab {
  readonly id: string;
  readonly rules: readonly ThreadRule[];
  readonly isView: boolean;
  /** It has a known rule and is not a view, so its rules claim threads. */
  readonly takesThreadsByRules: boolean;
}

/**
 * The tabs with their known rules and view flags, checked once per change of the tabs. The
 * per-thread loops read this, so the rule guard does not run for every thread.
 */
interface CompiledSidebarTabs {
  readonly assignments: SidebarTabs["assignments"];
  readonly defaultShowsAll: boolean;
  /** A rule reads the clock, so the tabs change with time and not only with the threads. */
  readonly usesClock: boolean;
  /** In tab order, which is the order rules claim threads in. */
  readonly tabs: readonly CompiledSidebarTab[];
  readonly byId: ReadonlyMap<string, CompiledSidebarTab>;
}

export function compileSidebarTabs(settings: SidebarTabs): CompiledSidebarTabs {
  const tabs = settings.tabs.map((tab): CompiledSidebarTab => {
    const rules = knownSidebarTabRules(tab);
    const isView = rules.some((rule) => rule.field === "tab");
    return { id: tab.id, rules, isView, takesThreadsByRules: rules.length > 0 && !isView };
  });
  return {
    assignments: settings.assignments,
    defaultShowsAll: defaultTabShowsAll(settings),
    usesClock: tabs.some((tab) => tab.rules.some((rule) => rule.field === "woke")),
    tabs,
    byId: new Map(tabs.map((tab) => [tab.id, tab])),
  };
}

const matchesEveryRule = (
  tab: CompiledSidebarTab,
  thread: ThreadRuleThread,
  context: ThreadRuleContext,
  tabId: string,
) => tab.rules.every((rule) => threadRuleMatches(rule, thread, context, tabId));

/** The tab that the rules alone give a thread: the first tab whose rules match it. */
function resolveRuleTabId(
  thread: ThreadRuleThread,
  compiled: CompiledSidebarTabs,
  context: ThreadRuleContext,
): string {
  const tab = compiled.tabs.find(
    (candidate) =>
      candidate.takesThreadsByRules &&
      matchesEveryRule(candidate, thread, context, DEFAULT_SIDEBAR_TAB_ID),
  );
  return tab?.id ?? DEFAULT_SIDEBAR_TAB_ID;
}

/** Whether a drag assignment can hold a thread: the default tab, or a tab that is not a view. */
const canHold = (compiled: CompiledSidebarTabs, tabId: string) =>
  tabId === DEFAULT_SIDEBAR_TAB_ID || compiled.byId.get(tabId)?.isView === false;

/** The tab that holds a thread. A drag assignment wins over the rules. */
export function resolveSidebarThreadTabId(
  thread: ThreadRuleThread,
  compiled: CompiledSidebarTabs,
  context: ThreadRuleContext,
): string {
  const assigned = compiled.assignments[sidebarTabThreadKey(thread)];
  return assigned !== undefined && canHold(compiled, assigned)
    ? assigned
    : resolveRuleTabId(thread, compiled, context);
}

/** Whether a tab shows a thread, given the tab that holds the thread. */
export function sidebarTabShowsThread(input: {
  readonly tabId: string;
  readonly thread: ThreadRuleThread;
  readonly threadTabId: string;
  readonly compiled: CompiledSidebarTabs;
  readonly context: ThreadRuleContext;
}): boolean {
  if (input.tabId === DEFAULT_SIDEBAR_TAB_ID) {
    return input.compiled.defaultShowsAll || input.threadTabId === DEFAULT_SIDEBAR_TAB_ID;
  }
  const tab = input.compiled.byId.get(input.tabId);
  if (tab === undefined) return false;
  if (!tab.isView) return input.threadTabId === tab.id;
  return matchesEveryRule(tab, input.thread, input.context, input.threadTabId);
}

/** The row of the open thread in the tab that it was opened in. See `holdOpenThread`. */
export interface HeldThread {
  readonly threadKey: string;
  /** What decides the tab of this thread. A change ends the hold, so its result shows at once. */
  readonly tabsKey: string;
  /** The selected tab. While it is `held`, the tab keeps the row. */
  readonly tabId: string;
  /** `waiting`: opened from outside its tab, and the automatic switch to it is still to come. */
  readonly phase: "waiting" | "held" | "ended";
  /** The tab holds the thread, and is not only a view of it. */
  readonly isHome: boolean;
}

/** Whether a tab only shows threads: a tab with a `tab` rule, or the first tab with every thread. */
export const sidebarTabIsView = (compiled: CompiledSidebarTabs, tabId: string) =>
  tabId === DEFAULT_SIDEBAR_TAB_ID
    ? compiled.defaultShowsAll
    : compiled.byId.get(tabId)?.isView === true;

export const heldTabsKey = (settings: SidebarTabs, threadKey: string) =>
  JSON.stringify([settings.tabs, settings.defaultTab, settings.assignments[threadKey]]);

/**
 * Keeps the open thread in the tab that it was opened in. Reading or answering a thread changes
 * its status, and without this the row would leave under the user and the next key would lose its
 * place. Opening a thread starts the hold. Another tab, a drop of the thread (`endHold`) or a
 * change of the tabs ends it until the thread is opened again.
 */
export function holdOpenThread(
  held: HeldThread | null,
  now: {
    readonly threadKey: string | null;
    readonly tabsKey: string;
    readonly tabId: string;
    /** The selected tab also shows threads of other tabs, so it must not take the thread. */
    readonly isView: boolean;
    /** The tab was selected for the open thread, and not by the user. */
    readonly autoSelected: boolean;
    /** The tab that the rules give the open thread, or null while the thread is not listed. */
    readonly threadTabId: string | null;
    /** Whether the rules show the open thread in the selected tab. */
    readonly shown: boolean;
  },
): HeldThread | null {
  const { threadKey, tabsKey, tabId, threadTabId } = now;
  if (threadKey === null) return null;
  if (held?.threadKey !== threadKey) {
    if (threadTabId === null) return null;
    const phase = now.shown ? "held" : "waiting";
    const isHome = now.shown && !now.isView && threadTabId === tabId;
    return { threadKey, tabsKey, tabId, phase, isHome };
  }
  if (held.phase === "ended" || (held.tabId === tabId && held.tabsKey === tabsKey)) return held;
  // The visit can land before the automatic switch, so the rules may not show the thread any more.
  return held.phase === "waiting" && now.autoSelected && held.tabsKey === tabsKey
    ? { ...held, tabId, phase: "held", isHome: true }
    : endHold(held);
}

export const endHold = (held: HeldThread): HeldThread => ({
  ...held,
  phase: "ended",
  isHome: false,
});

/**
 * Assigns threads to a tab, by drag or by "Assign to tab". A thread that the tab already holds does not change. An
 * assignment is written only where the rules give another tab, so a drop on the default tab
 * writes nothing for a thread that no rule claims.
 */
export function moveSidebarThreads(
  settings: SidebarTabs,
  threads: ReadonlyArray<ThreadRuleThread>,
  tabId: string,
  context: ThreadRuleContext,
): SidebarTabs {
  const compiled = compileSidebarTabs(settings);
  if (!canHold(compiled, tabId)) return settings;
  const assignments = { ...settings.assignments };
  for (const thread of threads) {
    if (resolveSidebarThreadTabId(thread, compiled, context) === tabId) continue;
    const key = sidebarTabThreadKey(thread);
    if (resolveRuleTabId(thread, compiled, context) === tabId) delete assignments[key];
    else assignments[key] = tabId;
  }
  return { ...settings, assignments };
}

/**
 * Drops assignments to a tab that cannot hold threads. An entry that the rules agree with stays,
 * because the drag must hold when the rules stop matching. Shells leave out archived and older
 * settled threads, so a thread the client does not hold keeps its entry. Limit: entries of deleted
 * threads stay; prune them if the synced settings grow large or shells start to report deletions.
 */
export function pruneSidebarTabAssignments(settings: SidebarTabs): SidebarTabs {
  const compiled = compileSidebarTabs(settings);
  const assignments = Object.fromEntries(
    Object.entries(settings.assignments).filter(([, tabId]) => canHold(compiled, tabId)),
  );
  return { ...settings, assignments };
}

/** A new tab named "Tab N" with the lowest free N. */
export function createSidebarTab(settings: SidebarTabs, id: string): SidebarTabs {
  const names = new Set(settings.tabs.map((tab) => tab.name));
  let index = settings.tabs.length + 1;
  while (names.has(`Tab ${index}`)) index += 1;
  return { ...settings, tabs: [...settings.tabs, { id, name: `Tab ${index}`, rules: [] }] };
}

/** Deletes a tab. Its dragged threads go back to the rules, and views stop naming it. */
export function deleteSidebarTab(settings: SidebarTabs, tabId: string): SidebarTabs {
  const assignments = Object.fromEntries(
    Object.entries(settings.assignments).filter(([, assigned]) => assigned !== tabId),
  );
  const tabs = settings.tabs
    .filter((tab) => tab.id !== tabId)
    .map((tab) => ({
      ...tab,
      // The rule stays, also with no values, so a view does not turn into a tab that holds threads.
      rules: tab.rules.map((rule) =>
        rule.field === "tab"
          ? { ...rule, values: rule.values.filter((value) => value !== tabId) }
          : rule,
      ),
    }));
  return { ...settings, tabs, assignments };
}

export function updateSidebarTab(
  settings: SidebarTabs,
  tabId: string,
  update: (tab: SidebarTab) => SidebarTab,
): SidebarTabs {
  return {
    ...settings,
    tabs: settings.tabs.map((tab) => (tab.id === tabId ? update(tab) : tab)),
  };
}

export function updateSidebarDefaultTab(
  settings: SidebarTabs,
  update: (tab: SidebarTabs["defaultTab"]) => SidebarTabs["defaultTab"],
): SidebarTabs {
  return { ...settings, defaultTab: update(settings.defaultTab) };
}

/** Moves a tab to a new position, counted among the tabs (the default tab is fixed). */
export function moveSidebarTab(settings: SidebarTabs, tabId: string, toIndex: number): SidebarTabs {
  const tab = settings.tabs.find((candidate) => candidate.id === tabId);
  if (tab === undefined) return settings;
  const rest = settings.tabs.filter((candidate) => candidate.id !== tabId);
  const index = Math.max(0, Math.min(toIndex, rest.length));
  return { ...settings, tabs: [...rest.slice(0, index), tab, ...rest.slice(index)] };
}

// Highest first. A tab shows the status of its most urgent thread.
const TAB_STATUS_PRIORITY: readonly SidebarTabStatusKind[] = [
  "approval",
  "input",
  "failed",
  "limited",
  "woke",
  "done",
  "working",
  "waiting",
];

/** The statuses that make a tab play its attention animation. */
export const SIDEBAR_TAB_ATTENTION_STATUSES: ReadonlySet<SidebarTabStatusKind> = new Set([
  "approval",
  "input",
  "failed",
  "limited",
]);

/** The tab status of one thread. It mirrors web `resolveSidebarThreadStatus`. */
function sidebarTabTopStatus(state: {
  readonly status: ThreadRuleStatus;
  readonly isUnread: boolean;
  readonly isWoke: boolean;
}): SidebarTabStatusKind | null {
  if (state.status !== "ready") return state.status;
  if (state.isWoke) return "woke";
  return state.isUnread ? "done" : null;
}

/** The most urgent status of a tab, or null when every thread rests. */
export function resolveSidebarTabStatus(
  states: ReadonlyArray<{
    readonly thread: ThreadRuleThread;
    readonly isWoke: boolean;
  }>,
): SidebarTabStatusKind | null {
  let best: SidebarTabStatusKind | null = null;
  for (const state of states) {
    const kind = sidebarTabTopStatus({
      status: threadRuleRowStatus(state.thread),
      isUnread: isThreadUnread(state.thread),
      isWoke: state.isWoke,
    });
    if (kind === null) continue;
    if (best === null || TAB_STATUS_PRIORITY.indexOf(kind) < TAB_STATUS_PRIORITY.indexOf(best)) {
      best = kind;
    }
  }
  return best;
}

/** The tabs that a rule on "Tab" can name: every other tab that holds threads. */
export const sidebarTabRuleOptions = (settings: SidebarTabs, tabId: string): ThreadRuleOption[] => [
  { value: DEFAULT_SIDEBAR_TAB_ID, label: sidebarDefaultTabName(settings) },
  ...settings.tabs
    .filter((tab) => tab.id !== tabId && !isSidebarTabView(tab))
    .map((tab) => ({ value: tab.id, label: tab.name })),
];

/**
 * The tabs that fit the bar, by index, in display order. Every tab that shows, shows whole; the
 * rest go to the "more" menu, which then takes `moreWidth`. The selected tab always shows: when
 * it would overflow, it takes the place of the last tabs that fit before it.
 */
export function fitSidebarTabItems(input: {
  readonly widths: readonly number[];
  readonly available: number;
  readonly gap: number;
  readonly moreWidth: number;
  readonly selectedIndex: number;
}): number[] {
  const { widths, gap, selectedIndex } = input;
  const all = widths.map((_, index) => index);
  const total = widths.reduce((sum, width) => sum + width, 0) + gap * (widths.length - 1);
  if (total <= input.available) return all;
  const budget = input.available - input.moreWidth - gap;
  const visible: number[] = [];
  let used = 0;
  for (const index of all) {
    const next = used + (visible.length === 0 ? 0 : gap) + widths[index]!;
    if (next > budget) break;
    visible.push(index);
    used = next;
  }
  if (selectedIndex < 0 || selectedIndex >= widths.length || visible.includes(selectedIndex)) {
    return visible;
  }
  const selectedWidth = widths[selectedIndex]!;
  while (visible.length > 0 && used + gap + selectedWidth > budget) {
    used -= widths[visible.pop()!]! + (visible.length === 0 ? 0 : gap);
  }
  return [...visible, selectedIndex];
}
