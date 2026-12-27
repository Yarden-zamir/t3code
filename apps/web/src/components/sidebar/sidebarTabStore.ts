/**
 * Fork: the open sidebar tab, per device. It lives in its own localStorage key, so routes
 * that unmount the sidebar (Settings) do not reset it.
 */
import { create } from "zustand";

import { DEFAULT_SIDEBAR_TAB_ID } from "./sidebarTabs.logic";

const STORAGE_KEY = "t3code:sidebar-tab:v1";

function readTabId(): string {
  if (typeof window === "undefined") return DEFAULT_SIDEBAR_TAB_ID;
  const stored = window.localStorage.getItem(STORAGE_KEY);
  return stored === null || stored.length === 0 ? DEFAULT_SIDEBAR_TAB_ID : stored;
}

interface SidebarTabStoreState {
  readonly tabId: string;
  /** The thread that the tab was selected for by itself, or null after a pick by the user. */
  readonly selectedForThreadKey: string | null;
  readonly setTabId: (tabId: string, selectedForThreadKey?: string) => void;
}

export const useSidebarTabStore = create<SidebarTabStoreState>((set) => ({
  tabId: readTabId(),
  selectedForThreadKey: null,
  setTabId: (tabId, selectedForThreadKey) => {
    if (typeof window !== "undefined") window.localStorage.setItem(STORAGE_KEY, tabId);
    set({ tabId, selectedForThreadKey: selectedForThreadKey ?? null });
  },
}));
