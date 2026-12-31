/** Fork: changes of the `sidebarTabs` setting. The clients and the server use the same ones. */
import type { SidebarTabEdit } from "@t3tools/contracts/forkSidebarTabEdit";
import {
  isKnownThreadRule,
  type SidebarTab,
  type SidebarTabs,
} from "@t3tools/contracts/sidebarTabs";

export const DEFAULT_SIDEBAR_TAB_ID = "default";

/** A tab with a rule on "Tab" shows the threads of other tabs and holds none itself. */
export const isSidebarTabView = (tab: Pick<SidebarTab, "rules">) =>
  tab.rules.some((rule) => isKnownThreadRule(rule) && rule.field === "tab");

/**
 * Drops assignments to a tab that cannot hold threads. An entry that the rules agree with stays,
 * because the drag must hold when the rules stop matching. Shells leave out archived and older
 * settled threads, so a thread the client does not hold keeps its entry. Limit: entries of deleted
 * threads stay; prune them if the synced settings grow large or shells start to report deletions.
 */
export function pruneSidebarTabAssignments(settings: SidebarTabs): SidebarTabs {
  const holding = new Set([
    DEFAULT_SIDEBAR_TAB_ID,
    ...settings.tabs.flatMap((tab) => (isSidebarTabView(tab) ? [] : tab.id)),
  ]);
  const assignments = Object.fromEntries(
    Object.entries(settings.assignments).filter(([, tabId]) => holding.has(tabId)),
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

/** The tabs after one change, or null when its tab is gone or cannot take the threads. */
export function applySidebarTabEdit(
  settings: SidebarTabs,
  edit: SidebarTabEdit,
): SidebarTabs | null {
  const { tabId } = edit;
  const isDefault = tabId === DEFAULT_SIDEBAR_TAB_ID;
  const at = settings.tabs.findIndex((tab) => tab.id === tabId);
  const tab = settings.tabs[at];
  const assign = (current: SidebarTabs, threadKeys: ReadonlyArray<string>, byRules: boolean) => {
    const assignments = { ...current.assignments };
    for (const key of threadKeys) {
      if (byRules) delete assignments[key];
      else assignments[key] = tabId;
    }
    return { ...current, assignments };
  };
  if (edit.type === "make") {
    // The answer to the first try got lost.
    if (tab !== undefined || isDefault) return settings;
    const tabs = [...settings.tabs, { id: tabId, name: edit.name, rules: [] }];
    return assign({ ...settings, tabs }, edit.threadKeys, false);
  }
  if (tab === undefined && !isDefault) return null;
  switch (edit.type) {
    case "rename": {
      const { name } = edit;
      if (!isDefault)
        return name === null
          ? settings
          : updateSidebarTab(settings, tabId, (current) => ({ ...current, name }));
      return updateSidebarDefaultTab(settings, ({ name: _, ...rest }) =>
        name === null ? rest : { ...rest, name },
      );
    }
    case "look": {
      const { type: _, tabId: __, ...look } = edit;
      return isDefault
        ? updateSidebarDefaultTab(settings, (current) => ({ ...current, ...look }))
        : updateSidebarTab(settings, tabId, (current) => ({ ...current, ...look }));
    }
    case "move":
      return isDefault ? settings : moveSidebarTab(settings, tabId, at + edit.by);
    case "delete":
      return isDefault ? settings : pruneSidebarTabAssignments(deleteSidebarTab(settings, tabId));
    case "assign":
      return tab !== undefined && isSidebarTabView(tab)
        ? null
        : assign(settings, edit.threadKeys, edit.byRules);
  }
}
