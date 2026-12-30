/**
 * Fork: the sidebar tab that a thread notification comes from. A tab with `mutesOtherTabs` keeps
 * the notifications of other tabs waiting while it is open. See `forkInAppNotifications.tsx`.
 */
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  compileSidebarTabs,
  DEFAULT_SIDEBAR_TAB_ID,
  resolveSidebarThreadTabId,
  sidebarDefaultTabName,
  sidebarTabShowsThread,
  sidebarTabThreadKey,
} from "@t3tools/client-runtime/state/sidebarTabs";
import {
  quietThreadShellList,
  resolveListedAncestorThreadRef,
} from "@t3tools/client-runtime/state/threads";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { isListedThreadLineage } from "@t3tools/contracts/orchestrationV2";

import { withLocalVisit } from "./components/sidebar/sidebarTabs.logic";
import { useSidebarTabStore } from "./components/sidebar/sidebarTabStore";
import { sidebarTabRuleContext } from "./components/sidebar/useSidebarTabs";
import { getClientSettings, subscribeClientSettings } from "./hooks/useSettings";
import {
  readSharedPrimarySetting,
  subscribeSharedPrimarySetting,
} from "./hooks/useSharedPrimarySetting";
import { appAtomRegistry } from "./rpc/atomRegistry";
import { environmentProjects } from "./state/projects";
import { primaryServerConfigAtom } from "./state/server";
import { environmentThreadShells } from "./state/threads";
import { isThreadPoppedOut } from "./threadPopoutStore";
import { useUiStateStore } from "./uiStateStore";

interface OtherTab {
  readonly name: string;
  readonly icon: string | undefined;
  /** The open tab mutes the other tabs. */
  readonly isMuted: boolean;
}

/** The tabs and threads of this moment, for any number of notifications. */
export function readNotificationTabs() {
  const shells = appAtomRegistry.get(environmentThreadShells.visibleThreadShellsAtom);
  const byKey = new Map(shells.map((shell) => [sidebarTabThreadKey(shell), shell]));
  const visits = useUiStateStore.getState().threadLastVisitedAtById;
  // Before the primary config arrives, and in the hosted app, there are no tabs.
  const hasTabs =
    getClientSettings().sidebarTabsEnabled && appAtomRegistry.get(primaryServerConfigAtom) !== null;
  const settings = readSharedPrimarySetting("sidebarTabs");
  const compiled = compileSidebarTabs(settings);
  const context = sidebarTabRuleContext(appAtomRegistry.get(environmentProjects.projectsAtom), 0);
  const { tabId: storedTabId, held } = useSidebarTabStore.getState();
  const openTab = settings.tabs.find((tab) => tab.id === storedTabId);
  const tabId = openTab?.id ?? DEFAULT_SIDEBAR_TAB_ID;
  const known = new Map<string, OtherTab | null>();

  const findOtherTab = (ref: ScopedThreadRef): OtherTab | null => {
    let key = scopedThreadKey(ref);
    let shell = byKey.get(key);
    // Only a helper thread or a side chat needs the search for the thread that lists it.
    if (shell && (!isListedThreadLineage(shell.lineage) || shell.delegatedFrom != null)) {
      key = scopedThreadKey(resolveListedAncestorThreadRef(ref, shells));
      shell = byKey.get(key);
    }
    if (shell === undefined) return null;
    if (held?.phase === "held" && held.tabId === tabId && held.threadKey === key) return null;
    const thread = withLocalVisit(shell, visits[key]);
    const threadTabId = resolveSidebarThreadTabId(thread, compiled, context);
    if (sidebarTabShowsThread({ tabId, thread, threadTabId, compiled, context })) return null;
    const tab = settings.tabs.find((candidate) => candidate.id === threadTabId);
    return {
      name: tab?.name ?? sidebarDefaultTabName(settings),
      icon: (tab ?? settings.defaultTab).icon,
      isMuted: (openTab ?? settings.defaultTab).mutesOtherTabs === true,
    };
  };
  return {
    /** The tab that holds the thread, or null when the open tab shows it or there are no tabs. */
    otherTabOf(ref: ScopedThreadRef): OtherTab | null {
      if (!hasTabs) return null;
      const key = scopedThreadKey(ref);
      const before = known.get(key);
      if (before !== undefined) return before;
      const tab = findOtherTab(ref);
      known.set(key, tab);
      return tab;
    },
    /** The sidebar shows the tab of an opened thread a moment before the visit counts. */
    isOpen: (ref: ScopedThreadRef): boolean =>
      scopedThreadKey(ref) === held?.threadKey && !isThreadPoppedOut(ref),
    /** When the user last visited the thread, or undefined when it is gone or archived. */
    visitOf(ref: ScopedThreadRef): string | null | undefined {
      const key = scopedThreadKey(ref);
      const shell = byKey.get(key);
      if (shell === undefined || shell.archivedAt !== null) return undefined;
      return withLocalVisit(shell, visits[key]).lastVisitedAt ?? null;
    },
  };
}
export type NotificationTabs = ReturnType<typeof readNotificationTabs>;

let isSilent = false;
/** A notification that shows after a wait makes no sound. */
export function withoutSound<A>(present: () => A): A {
  isSilent = true;
  try {
    return present();
  } finally {
    isSilent = false;
  }
}

/** Whether the open tab keeps the sound of this thread back. Without the focus no tab is in use. */
export const isMutedByOpenTab = (ref: ScopedThreadRef): boolean =>
  isSilent ||
  (document.visibilityState === "visible" &&
    document.hasFocus() &&
    readNotificationTabs().otherTabOf(ref)?.isMuted === true);

// Streaming ticks do not reach it.
const threadShellsAtom = quietThreadShellList(environmentThreadShells.visibleThreadShellsAtom);

/** Runs `run` after a change of what `readNotificationTabs` reads. */
export function observeNotificationTabs(run: () => void): () => void {
  const stops = [
    useSidebarTabStore.subscribe(run),
    useUiStateStore.subscribe((state, before) => {
      if (state.threadLastVisitedAtById !== before.threadLastVisitedAtById) run();
    }),
    subscribeClientSettings(run),
    subscribeSharedPrimarySetting("sidebarTabs", run),
    appAtomRegistry.subscribe(threadShellsAtom, run),
    appAtomRegistry.subscribe(environmentProjects.projectsAtom, run),
  ];
  return () => {
    for (const stop of stops) stop();
  };
}
