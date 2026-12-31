/**
 * Fork: what a client shows of the sidebar tabs: each tab with its status and counts, and which tab
 * is open. Which tab holds a thread is in `state/sidebarTabs.ts`.
 */
import type { SidebarTabs } from "@t3tools/contracts/sidebarTabs";

import type { EnvironmentThreadShell } from "../state/models.ts";
import { forkEffectiveSnoozed, forkThreadWokeAt } from "../state/forkTerminalThreads.ts";
import {
  type compileSidebarTabs,
  DEFAULT_SIDEBAR_TAB_ID,
  type HeldThread,
  heldTabsKey,
  endHold,
  holdOpenThread,
  mostUrgentStatus,
  resolveSidebarTabStatus,
  resolveSidebarThreadTabId,
  sidebarDefaultTabName,
  sidebarTabIsView,
  type SidebarTabStatusKind,
  sidebarTabShowsThread,
  sidebarTabThreadKey,
} from "../state/sidebarTabs.ts";
import type { ThreadRuleContext } from "./threadRules.ts";

type CompiledTabs = ReturnType<typeof compileSidebarTabs>;

export interface DescribedSidebarTab<Thread> {
  readonly id: string;
  readonly name: string;
  readonly isDefault: boolean;
  /** It shows threads of other tabs, so no thread can be assigned to it. */
  readonly isView: boolean;
  /** An id of the tab icon set, `none`, or undefined for the default dot. */
  readonly icon: string | undefined;
  readonly showName: boolean;
  readonly mutesOtherTabs: boolean;
  /** The threads that the tab shows, without the settled ones. */
  readonly openThreads: ReadonlyArray<Thread>;
  /** The most urgent status of the threads that are not asleep. */
  readonly status: SidebarTabStatusKind | null;
  /** How many of them ask something or have news. */
  readonly waitingCount: number;
}

const RESTING: ReadonlySet<SidebarTabStatusKind> = new Set(["working", "waiting"]);

/** Every tab in tab order, the first one first. */
export function describeSidebarTabs<Thread extends EnvironmentThreadShell>(input: {
  readonly threads: ReadonlyArray<Thread>;
  readonly settings: SidebarTabs;
  readonly compiled: CompiledTabs;
  readonly showsThread: (tabId: string, thread: Thread) => boolean;
  readonly now: string;
}): ReadonlyArray<DescribedSidebarTab<Thread>> {
  const { settings, compiled, showsThread, now } = input;
  const states = input.threads.map((thread) => {
    const { lastVisitedAt } = thread;
    const wokeAt = forkThreadWokeAt(thread, { now });
    const settled = thread.settledOverride === "settled";
    const asleep = settled || forkEffectiveSnoozed(thread, { now });
    const isWoke =
      wokeAt !== null &&
      !settled &&
      (lastVisitedAt == null || Date.parse(lastVisitedAt) < Date.parse(wokeAt));
    const status = asleep ? null : resolveSidebarTabStatus([{ thread, isWoke }]);
    return { thread, settled, status };
  });
  const describe = (id: string, name: string, look: SidebarTabs["defaultTab"]) => {
    const shown = states.filter(({ thread }) => showsThread(id, thread));
    return {
      id,
      name,
      isDefault: id === DEFAULT_SIDEBAR_TAB_ID,
      isView: compiled.byId.get(id)?.isView === true,
      icon: look.icon,
      showName: look.showName !== false,
      mutesOtherTabs: look.mutesOtherTabs === true,
      openThreads: shown.flatMap(({ settled, thread }) => (settled ? [] : [thread])),
      status: mostUrgentStatus(shown.map(({ status }) => status)),
      waitingCount: shown.filter(({ status }) => status !== null && !RESTING.has(status)).length,
    };
  };
  return [
    describe(DEFAULT_SIDEBAR_TAB_ID, sidebarDefaultTabName(settings), settings.defaultTab),
    ...settings.tabs.map((tab) => describe(tab.id, tab.name, tab)),
  ];
}

/** The open tab of a client that keeps it outside React. */
export interface OpenSidebarTab {
  readonly tabId: string;
  /** The open thread whose tab was looked up. Only the next one can switch the tab. */
  readonly followed: string | null;
  /** The row that the open tab keeps, also when the rules give it to another tab. */
  readonly held: HeldThread | null;
}

/** The state, with the first tab open when another device deleted the open one. */
export const existingOpenTab = (state: OpenSidebarTab, compiled: CompiledTabs): OpenSidebarTab =>
  state.tabId === DEFAULT_SIDEBAR_TAB_ID || compiled.byId.has(state.tabId)
    ? state
    : { ...state, tabId: DEFAULT_SIDEBAR_TAB_ID };

/** The user picked a tab. Then the tab before it no longer keeps the open thread. */
export const pickSidebarTab = (state: OpenSidebarTab, tabId: string): OpenSidebarTab => ({
  ...state,
  tabId,
  held: state.held === null || state.tabId === tabId ? state.held : endHold(state.held),
});

/** The user put a thread into a tab. Then no other tab keeps it. */
export const releaseHeldThread = (state: OpenSidebarTab, threadKey: string): OpenSidebarTab =>
  state.held?.threadKey === threadKey ? { ...state, held: endHold(state.held) } : state;

/**
 * The open tab after the open thread or the tabs changed. A thread that opens from a link, a
 * notification or another tab brings its tab along. While it stays open, the user can go to other
 * tabs, and the tab that it was opened in keeps its row.
 */
export function followOpenThread(
  state: OpenSidebarTab,
  now: {
    readonly settings: SidebarTabs;
    readonly compiled: CompiledTabs;
    readonly context: ThreadRuleContext;
    readonly threadKey: string | null;
    /** The open thread, or null while the list does not have it. */
    readonly thread: EnvironmentThreadShell | null;
  },
): OpenSidebarTab {
  const { settings, compiled, context, threadKey, thread } = now;
  if (threadKey === null) {
    return state.followed === null && state.held === null
      ? state
      : { ...state, followed: null, held: null };
  }
  if (thread === null) return state;
  const threadTabId = resolveSidebarThreadTabId(thread, compiled, context);
  const shows = (tabId: string) =>
    sidebarTabShowsThread({ tabId, thread, threadTabId, compiled, context });
  const openTabId = existingOpenTab(state, compiled).tabId;
  const tabId = state.followed === threadKey || shows(openTabId) ? openTabId : threadTabId;
  const held = holdOpenThread(state.held, {
    threadKey,
    tabsKey: heldTabsKey(settings, threadKey),
    tabId,
    isView: sidebarTabIsView(compiled, tabId),
    autoSelected: false,
    threadTabId,
    shown: shows(tabId),
  });
  return state.followed === threadKey && state.held === held && state.tabId === tabId
    ? state
    : { tabId, followed: threadKey, held };
}

const tabIds = new WeakMap<
  CompiledTabs,
  { readonly context: ThreadRuleContext; readonly byThread: WeakMap<object, string> }
>();

/** The tab of a thread, worked out once while neither the tabs, the context nor the thread change. */
function threadTabIdOf(
  thread: EnvironmentThreadShell,
  compiled: CompiledTabs,
  context: ThreadRuleContext,
): string {
  let known = tabIds.get(compiled);
  if (known?.context !== context) {
    known = { context, byThread: new WeakMap() };
    tabIds.set(compiled, known);
  }
  const before = known.byThread.get(thread);
  if (before !== undefined) return before;
  const tabId = resolveSidebarThreadTabId(thread, compiled, context);
  known.byThread.set(thread, tabId);
  return tabId;
}

/**
 * Whether a tab shows a thread. The tab that the open thread was opened in keeps it, also when the
 * rules give it to another tab. Until then it lives in no other one, but views can show it.
 */
export function openTabShowsThread(
  { tabId, held }: Pick<OpenSidebarTab, "tabId" | "held">,
  thread: EnvironmentThreadShell,
  tabs: { readonly compiled: CompiledTabs; readonly context: ThreadRuleContext },
): boolean {
  const isHeld = held?.phase === "held" && held.threadKey === sidebarTabThreadKey(thread);
  if (isHeld && held.tabId === tabId) return true;
  const threadTabId =
    isHeld && held.isHome ? held.tabId : threadTabIdOf(thread, tabs.compiled, tabs.context);
  return sidebarTabShowsThread({ ...tabs, tabId, thread, threadTabId });
}
