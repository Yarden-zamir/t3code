/** Fork: what a menu does with a sidebar tab, and "Assign to tab" in the menu of a thread. */
import {
  deleteSidebarTab,
  moveSidebarTab,
  moveSidebarThreads,
  resolveSidebarThreadTabId,
  updateSidebarTab,
} from "@t3tools/client-runtime/state/sidebarTabs";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import type { SidebarTabs } from "@t3tools/contracts/sidebarTabs";
import { msg } from "gt-i18n";

import { m, type MessageResolver } from "../../i18n/messages.ts";
import { openTabDetail } from "../../navigation/rootNavigation.ts";
import { threadRuleContextAtom } from "../../state/forkListedThreads.ts";
import {
  addSidebarTab,
  canEditSidebarTabsAtom,
  editSidebarTabs,
  openSidebarTabIdAtom,
  selectSidebarTab,
  sidebarTabsAtom,
} from "../../state/forkSidebarTabs.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import type { MenuEntry } from "../../ui/ContextMenu.tsx";
import { confirm, prompt, showToast } from "../../ui/uikit.ts";
import { handleThreadSkillEntry, withThreadSkills } from "../thread/forkPinnedSkills.tsx";

/** Asks for the name first, so that a cancel leaves nothing behind. */
async function newTab(thread?: EnvironmentThreadShell): Promise<void> {
  const name = (
    await prompt({
      title: m(msg("New tab")),
      placeholder: m(msg("Tab name")),
      initialValue: "",
      confirmText: m(msg({ context: "button, makes a new tab" })`Create`),
    })
  )?.trim();
  if (!name) return;
  addSidebarTab((settings, id) => {
    const named = updateSidebarTab(settings, id, (tab) => ({ ...tab, name }));
    return thread === undefined
      ? named
      : moveSidebarThreads(named, [thread], id, appAtomRegistry.get(threadRuleContextAtom));
  });
}

export async function deleteTab(tabId: string, name: string): Promise<boolean> {
  const confirmed = await confirm({
    title: m(msg`Delete the tab ${{ name }}?`),
    message: m(msg("Its threads stay. They go to the tab of their rules, or to the first tab.")),
    confirmText: m(msg("Delete")),
    destructive: true,
  });
  return confirmed && editSidebarTabs((current) => deleteSidebarTab(current, tabId));
}

/** The menu of a tab: hold the tab, or tap the button at the end of the bar for the open one. */
export function tabMenu(
  tabId: string,
  saved: SidebarTabs["tabs"],
  canEdit: boolean,
  m: MessageResolver,
): ReadonlyArray<MenuEntry> {
  const at = saved.findIndex((tab) => tab.id === tabId);
  const disabled = !canEdit;
  return [
    { id: "edit", title: m(msg("Edit tab…")), systemImage: "pencil", disabled },
    ...(at > 0
      ? [{ id: "left", title: m(msg("Move left")), systemImage: "arrow.left", disabled }]
      : []),
    ...(at !== -1 && at < saved.length - 1
      ? [{ id: "right", title: m(msg("Move right")), systemImage: "arrow.right", disabled }]
      : []),
    { id: "new", title: m(msg("New tab…")), systemImage: "plus", disabled },
    ...(at === -1
      ? []
      : [
          {
            id: "delete",
            title: m(msg("Delete tab")),
            systemImage: "trash",
            destructive: true,
            disabled,
          },
        ]),
  ];
}

export function handleTabMenu(tabId: string, name: string, action: string): void {
  const move = (places: number) =>
    void editSidebarTabs((current) => {
      const at = current.tabs.findIndex((tab) => tab.id === tabId);
      return at === -1 ? current : moveSidebarTab(current, tabId, at + places);
    });
  if (action === "edit") openTabDetail("Chats", "ForkSidebarTab", { tabId });
  else if (action === "left") move(-1);
  else if (action === "right") move(1);
  else if (action === "new") void newTab();
  else if (action === "delete") void deleteTab(tabId, name);
}

const ASSIGN = "fork-tab:";
const NEW = `${ASSIGN}new`;
const TO = `${ASSIGN}to:`;
const NOTICE_MS = 4_000;

/** The menu of a thread with its skills and "Assign to tab" above "Select". */
export function withForkEntries(
  menu: ReadonlyArray<MenuEntry>,
  thread: EnvironmentThreadShell,
): ReadonlyArray<MenuEntry> {
  const entries = withThreadSkills(menu, thread);
  // Read when the menu opens, so the rows subscribe to nothing.
  const tabs = appAtomRegistry.get(sidebarTabsAtom);
  if (tabs === null) return entries;
  const context = appAtomRegistry.get(threadRuleContextAtom);
  const current = resolveSidebarThreadTabId(thread, tabs.compiled, context);
  const assign = {
    id: ASSIGN,
    title: m(msg("Assign to tab")),
    systemImage: "folder",
    disabled: !appAtomRegistry.get(canEditSidebarTabsAtom),
    children: [
      // A view shows the threads of other tabs and holds none.
      ...[...tabs.names].flatMap(([id, title]) =>
        tabs.compiled.byId.get(id)?.isView === true
          ? []
          : [{ id: `${TO}${id}`, title, on: id === current }],
      ),
      { id: NEW, title: m(msg("New tab…")), systemImage: "plus" },
    ],
  };
  const at = entries.findIndex((entry) => entry.id === "select");
  return [...entries.slice(0, at), assign, ...entries.slice(at)];
}

/** True for an entry that `withForkEntries` added. */
export function handleForkThreadEntry(thread: EnvironmentThreadShell, id: string): boolean {
  if (id === NEW) void newTab(thread);
  else if (id.startsWith(TO)) assign(thread, id.slice(TO.length));
  else return handleThreadSkillEntry(thread, id);
  return true;
}

/** The row can leave the open tab at once, so a notice says where it is. */
function assign(thread: EnvironmentThreadShell, tabId: string): void {
  const context = appAtomRegistry.get(threadRuleContextAtom);
  const name = appAtomRegistry.get(sidebarTabsAtom)?.names.get(tabId);
  if (name === undefined) return;
  if (!editSidebarTabs((current) => moveSidebarThreads(current, [thread], tabId, context))) return;
  if (appAtomRegistry.get(openSidebarTabIdAtom) === tabId) return;
  const hide = showToast({
    message: m(msg`Now in the tab ${{ name }}`),
    actionTitle: m(msg({ context: "button, opens the tab that a thread went to" })`Show`),
    inSidebar: true,
    onAction: () => selectSidebarTab(tabId),
    onDismiss: () => {},
  });
  setTimeout(hide, NOTICE_MS);
}
