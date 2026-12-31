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
  holdOpenThread,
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
    return { thread, settled, asleep, isWoke, waits: status !== null && !RESTING.has(status) };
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
      status: resolveSidebarTabStatus(shown.filter(({ asleep }) => !asleep)),
      waitingCount: shown.filter(({ waits }) => waits).length,
    };
  };
  return [
    describe(DEFAULT_SIDEBAR_TAB_ID, sidebarDefaultTabName(settings), settings.defaultTab),
    ...settings.tabs.map((tab) => describe(tab.id, tab.name, tab)),
  ];
}

/** The tab, or the first one when another device deleted it. */
export const existingTabId = (tabId: string, compiled: CompiledTabs) =>
  compiled.byId.has(tabId) ? tabId : DEFAULT_SIDEBAR_TAB_ID;

/** The open tab of a client that keeps it outside React. */
export interface OpenSidebarTab {
  readonly tabId: string;
  /** The open thread whose tab was looked up. Only the next one can switch the tab. */
  readonly followed: string | null;
  /** The row that the open tab keeps, also when the rules give it to another tab. */
  readonly held: HeldThread | null;
}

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
  const openTabId = existingTabId(state.tabId, compiled);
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

/** Whether a tab shows a thread, with the row that the open tab keeps. */
export function openTabShowsThread(
  { tabId, held }: OpenSidebarTab,
  thread: EnvironmentThreadShell,
  tabs: { readonly compiled: CompiledTabs; readonly context: ThreadRuleContext },
): boolean {
  return (
    (held?.phase === "held" &&
      held.tabId === tabId &&
      held.threadKey === sidebarTabThreadKey(thread)) ||
    sidebarTabShowsThread({
      ...tabs,
      tabId,
      thread,
      threadTabId: threadTabIdOf(thread, tabs.compiled, tabs.context),
    })
  );
}
