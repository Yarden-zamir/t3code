/**
 * Fork: the sidebar tab that a thread notification comes from. A tab with `mutesOtherTabs` keeps
 * the notifications of other tabs waiting while it is open. See `forkInAppNotifications.tsx`.
 */
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  compileSidebarTabs,
  DEFAULT_SIDEBAR_TAB_ID,
  resolveSidebarThreadTabId,
  sidebarDefaultTabName,
  sidebarTabShowsThread,
  sidebarTabThreadKey,
} from "@t3tools/client-runtime/state/sidebarTabs";
import { resolveListedAncestorThreadRef } from "@t3tools/client-runtime/state/threads";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";

import { withLocalVisit } from "./components/sidebar/sidebarTabs.logic";
import { useSidebarTabStore } from "./components/sidebar/sidebarTabStore";
import { sidebarTabRuleContext } from "./components/sidebar/useSidebarTabs";
import { getClientSettings, subscribeClientSettings } from "./hooks/useSettings";
import { appAtomRegistry } from "./rpc/atomRegistry";
import { environmentProjects } from "./state/projects";
import { primaryServerConfigAtom, primaryServerSettingsAtom } from "./state/server";
import { environmentThreadShells } from "./state/threads";
import { useUiStateStore } from "./uiStateStore";

export interface OtherTab {
  readonly name: string;
  readonly icon: string | undefined;
  /** The open tab mutes the other tabs. */
  readonly isMuted: boolean;
}

const readThreads = () => appAtomRegistry.get(environmentThreadShells.visibleThreadShellsAtom);

/** The tab that holds the thread, or null when the open tab shows it or there are no tabs. */
export function otherTabOf(ref: ScopedThreadRef): OtherTab | null {
  // Before the primary config arrives, and in the hosted app, there are no tabs.
  if (!getClientSettings().sidebarTabsEnabled || !appAtomRegistry.get(primaryServerConfigAtom))
    return null;
  const settings = appAtomRegistry.get(primaryServerSettingsAtom).sidebarTabs;
  const { tabId: storedTabId, held } = useSidebarTabStore.getState();
  const openTab = settings.tabs.find((tab) => tab.id === storedTabId);
  const tabId = openTab?.id ?? DEFAULT_SIDEBAR_TAB_ID;
  const threads = readThreads();
  const listed = resolveListedAncestorThreadRef(ref, threads);
  const shell = threads.find(
    (thread) => thread.id === listed.threadId && thread.environmentId === listed.environmentId,
  );
  if (shell === undefined) return null;
  const key = sidebarTabThreadKey(shell);
  if (held?.phase === "held" && held.tabId === tabId && held.threadKey === key) return null;
  const thread = withLocalVisit(shell, useUiStateStore.getState().threadLastVisitedAtById[key]);
  const compiled = compileSidebarTabs(settings);
  const context = sidebarTabRuleContext(appAtomRegistry.get(environmentProjects.projectsAtom), 0);
  const threadTabId = resolveSidebarThreadTabId(thread, compiled, context);
  if (sidebarTabShowsThread({ tabId, thread, threadTabId, compiled, context })) return null;
  const tab = settings.tabs.find((candidate) => candidate.id === threadTabId);
  return {
    name: tab?.name ?? sidebarDefaultTabName(settings),
    icon: (tab ?? settings.defaultTab).icon,
    isMuted: (openTab ?? settings.defaultTab).mutesOtherTabs === true,
  };
}

/** Whether the user still has to hear of what happened in the thread at `since`. */
export function isUnseenSince(ref: ScopedThreadRef, since: number): boolean {
  const thread = readThreads().find(
    (candidate) => candidate.id === ref.threadId && candidate.environmentId === ref.environmentId,
  );
  if (thread === undefined || thread.archivedAt !== null) return false;
  const key = sidebarTabThreadKey(thread);
  const { lastVisitedAt } = withLocalVisit(
    thread,
    useUiStateStore.getState().threadLastVisitedAtById[key],
  );
  return lastVisitedAt == null || Date.parse(lastVisitedAt) < since;
}

/** Whether the open tab keeps the sound of this thread back. Without the focus no tab is in use. */
export const isMutedByOpenTab = (ref: ScopedThreadRef): boolean =>
  document.visibilityState === "visible" &&
  document.hasFocus() &&
  otherTabOf(scopeThreadRef(ref.environmentId, ref.threadId))?.isMuted === true;

/** Runs `run` when another tab opens or the tabs change. */
export function observeOpenTab(run: () => void): () => void {
  const stops = [
    useSidebarTabStore.subscribe(run),
    subscribeClientSettings(run),
    appAtomRegistry.subscribe(primaryServerSettingsAtom, run),
  ];
  return () => {
    for (const stop of stops) stop();
  };
}
