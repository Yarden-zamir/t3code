/**
 * Fork: the open sidebar tab, per device. It lives in its own localStorage key, so routes
 * that unmount the sidebar (Settings) do not reset it.
 */
import { create } from "zustand";

import { DEFAULT_SIDEBAR_TAB_ID, type HeldThread } from "./sidebarTabs.logic";

const STORAGE_KEY = "t3code:sidebar-tab:v1";
const HELD_STORAGE_KEY = "t3code:sidebar-tab-held:v1";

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

/** The row that the tab kept before a reload, so a thread that was read there stays in view. */
export function readHeldThread(): HeldThread | null {
  try {
    const { threadKey, tabsKey, tabId, isHome } = JSON.parse(
      window.localStorage.getItem(HELD_STORAGE_KEY) ?? "null",
    );
    return typeof threadKey === "string" && typeof tabsKey === "string" && typeof tabId === "string"
      ? { threadKey, tabsKey, tabId, phase: "held", isHome: isHome === true }
      : null;
  } catch {
    return null;
  }
}

export function writeHeldThread(held: HeldThread | null): void {
  if (held?.phase === "held") {
    window.localStorage.setItem(HELD_STORAGE_KEY, JSON.stringify(held));
  } else {
    window.localStorage.removeItem(HELD_STORAGE_KEY);
  }
}
