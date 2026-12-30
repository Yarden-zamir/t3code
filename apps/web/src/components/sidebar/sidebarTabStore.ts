/**
 * Fork: the open sidebar tab of this window. It is kept in sessionStorage, so routes that unmount
 * the sidebar (Settings) and a reload do not reset it. A new window starts with the last tab of
 * the device, from localStorage.
 */
import { create } from "zustand";

import { DEFAULT_SIDEBAR_TAB_ID, type HeldThread } from "./sidebarTabs.logic";

const STORAGE_KEY = "t3code:sidebar-tab:v1";
const HELD_STORAGE_KEY = "t3code:sidebar-tab-held:v1";

/** Blocked or full storage must not break the sidebar: the state in memory still works. */
function tryStorage<T>(use: () => T): T | null {
  try {
    return use();
  } catch {
    return null;
  }
}

function readTabId(): string {
  const ofWindow = tryStorage(() => window.sessionStorage.getItem(STORAGE_KEY));
  if (ofWindow) return ofWindow;
  const tabId =
    tryStorage(() => window.localStorage.getItem(STORAGE_KEY)) || DEFAULT_SIDEBAR_TAB_ID;
  // Without this, a reload would take the tab that another window selected in the meantime.
  tryStorage(() => window.sessionStorage.setItem(STORAGE_KEY, tabId));
  return tabId;
}

interface SidebarTabStoreState {
  readonly tabId: string;
  /** The thread that the tab was selected for by itself, or null after a pick by the user. */
  readonly selectedForThreadKey: string | null;
  /** The row that the open tab keeps, also when the rules give it to another tab. */
  readonly held: HeldThread | null;
  readonly setTabId: (tabId: string, selectedForThreadKey?: string) => void;
}

export const useSidebarTabStore = create<SidebarTabStoreState>((set) => ({
  tabId: readTabId(),
  selectedForThreadKey: null,
  held: null,
  setTabId: (tabId, selectedForThreadKey) => {
    tryStorage(() => window.sessionStorage.setItem(STORAGE_KEY, tabId));
    tryStorage(() => window.localStorage.setItem(STORAGE_KEY, tabId));
    set({ tabId, selectedForThreadKey: selectedForThreadKey ?? null });
  },
}));

/** The row that the tab kept before a reload, so a thread that was read there stays in view. */
export const readHeldThread = (): HeldThread | null =>
  tryStorage(() => {
    const { threadKey, tabsKey, tabId, isHome } = JSON.parse(
      window.sessionStorage.getItem(HELD_STORAGE_KEY) ?? "null",
    );
    return typeof threadKey === "string" && typeof tabsKey === "string" && typeof tabId === "string"
      ? { threadKey, tabsKey, tabId, phase: "held", isHome: isHome === true }
      : null;
  });

export function writeHeldThread(held: HeldThread | null): void {
  useSidebarTabStore.setState({ held });
  tryStorage(() => {
    // Removed first: when the write fails, a reload must not bring an older row back.
    window.sessionStorage.removeItem(HELD_STORAGE_KEY);
    if (held?.phase === "held") {
      window.sessionStorage.setItem(HELD_STORAGE_KEY, JSON.stringify(held));
    }
  });
}
