/** Fork: what a menu does with a sidebar tab, and "Assign to tab" in the menu of a thread. */
import {
  resolveRuleTabId,
  resolveSidebarThreadTabId,
  sidebarTabThreadKey,
} from "@t3tools/client-runtime/state/sidebarTabs";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { SIDEBAR_TAB_NAME_MAX_LENGTH } from "@t3tools/contracts/forkSidebarTabEdit";
import type { SidebarTabs } from "@t3tools/contracts/sidebarTabs";
import { msg } from "gt-i18n";

import { m, type MessageResolver } from "../../i18n/messages.ts";
import { openTabDetail } from "../../navigation/rootNavigation.ts";
import { randomUUID } from "../../platform/native.ts";
import { threadRuleContextAtom } from "../../state/forkListedThreads.ts";
import {
  editSidebarTabs,
  openSidebarTabAtom,
  releaseThread,
  selectSidebarTab,
  sidebarTabsAtom,
  sidebarTabsBlockAtom,
  tabsStillShown,
} from "../../state/forkSidebarTabs.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import type { MenuEntry } from "../../ui/ContextMenu.tsx";
import { confirm, prompt, showToast } from "../../ui/uikit.ts";
import { handleThreadSkillEntry, withThreadSkills } from "../thread/forkPinnedSkills.tsx";

/** Asks for the name first, so that a cancel leaves nothing behind. */
async function newTab(environmentId: EnvironmentId, thread?: EnvironmentThreadShell) {
  const name = (
    await prompt({
      title: m(msg("New tab")),
      placeholder: m(msg("Tab name")),
      initialValue: "",
      confirmText: m(msg({ context: "button, makes a new tab" })`Create`),
    })
  )?.trim();
  if (!name) return;
  const tabId = randomUUID();
  const threadKeys = thread === undefined ? [] : [sidebarTabThreadKey(thread)];
  const edit = {
    type: "make",
    tabId,
    name: name.slice(0, SIDEBAR_TAB_NAME_MAX_LENGTH),
    threadKeys,
  } as const;
  if (!(await editSidebarTabs(environmentId, edit))) return;
  for (const threadKey of threadKeys) releaseThread(threadKey);
  selectSidebarTab(tabId);
}

export async function deleteTab(
  environmentId: EnvironmentId,
  tabId: string,
  name: string,
): Promise<boolean> {
  const confirmed = await confirm({
    title: m(msg`Delete the tab ${{ name }}?`),
    message: m(msg("Its threads stay. They go to the tab of their rules, or to the first tab.")),
    confirmText: m(msg("Delete")),
    destructive: true,
  });
  return confirmed && editSidebarTabs(environmentId, { type: "delete", tabId });
}

/**
 * The menu of a tab: hold the tab, or tap the button at the end of the bar for the open one. Each
 * id names the machine and the tab: both can change under an open menu.
 */
export function tabMenu(
  environmentId: EnvironmentId,
  tabId: string,
  saved: SidebarTabs["tabs"],
  /** Why nothing can change now, or null. */
  block: string | null,
  m: MessageResolver,
): ReadonlyArray<MenuEntry> {
  const id = (action: "edit" | "left" | "right" | "new" | "delete") =>
    JSON.stringify([action, environmentId, tabId]);
  const at = saved.findIndex((tab) => tab.id === tabId);
  const disabled = block !== null;
  return [
    {
      id: id("edit"),
      title: m(msg("Edit tab…")),
      systemImage: "pencil",
      disabled,
      ...(block === null ? {} : { subtitle: m(block) }),
    },
    ...(at > 0
      ? [{ id: id("left"), title: m(msg("Move left")), systemImage: "arrow.left", disabled }]
      : []),
    ...(at !== -1 && at < saved.length - 1
      ? [{ id: id("right"), title: m(msg("Move right")), systemImage: "arrow.right", disabled }]
      : []),
    { id: id("new"), title: m(msg("New tab…")), systemImage: "plus", disabled },
    ...(at === -1
      ? []
      : [
          {
            id: id("delete"),
            title: m(msg("Delete tab")),
            systemImage: "trash",
            destructive: true,
            disabled,
          },
        ]),
  ];
}

export function handleTabMenu(id: string): void {
  const [action, environment, tabId] = JSON.parse(id) as [string, string, string];
  const environmentId = EnvironmentId.make(environment);
  const name = tabsStillShown(environmentId, tabId)?.names.get(tabId);
  if (name === undefined) return;
  if (action === "edit") openTabDetail("Chats", "ForkSidebarTab", { environmentId, tabId });
  else if (action === "left") void editSidebarTabs(environmentId, { type: "move", tabId, by: -1 });
  else if (action === "right") void editSidebarTabs(environmentId, { type: "move", tabId, by: 1 });
  else if (action === "new") void newTab(environmentId);
  else if (action === "delete") void deleteTab(environmentId, tabId, name);
}

const ASSIGN = "fork-tab:";
/** An id names the machine and the tab, as in the menu of a tab. Without a tab, it makes one. */
const assignId = (environmentId: EnvironmentId, tabId: string | null) =>
  ASSIGN + JSON.stringify([environmentId, tabId]);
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
  const { environmentId } = tabs;
  const block = appAtomRegistry.get(sidebarTabsBlockAtom(environmentId));
  const assign = {
    id: ASSIGN,
    title: m(msg("Assign to tab")),
    systemImage: "folder",
    disabled: block !== null,
    ...(block === null ? {} : { subtitle: m(block) }),
    children: [
      // A view shows the threads of other tabs and holds none.
      ...[...tabs.names].flatMap(([id, title]) =>
        tabs.compiled.byId.get(id)?.isView === true
          ? []
          : [{ id: assignId(environmentId, id), title, on: id === current }],
      ),
      { id: assignId(environmentId, null), title: m(msg("New tab…")), systemImage: "plus" },
    ],
  };
  const at = entries.findIndex((entry) => entry.id === "select");
  return [...entries.slice(0, at), assign, ...entries.slice(at)];
}

/** True for an entry that `withForkEntries` added. */
export function handleForkThreadEntry(thread: EnvironmentThreadShell, id: string): boolean {
  if (!id.startsWith(ASSIGN)) return handleThreadSkillEntry(thread, id);
  const [environment, tabId] = JSON.parse(id.slice(ASSIGN.length)) as [string, string | null];
  const environmentId = EnvironmentId.make(environment);
  if (tabId === null) void newTab(environmentId, thread);
  else void assign(thread, environmentId, tabId);
  return true;
}

/** The row can leave the open tab at once, so a notice says where it is. */
async function assign(
  thread: EnvironmentThreadShell,
  environmentId: EnvironmentId,
  tabId: string,
): Promise<void> {
  const tabs = tabsStillShown(environmentId, tabId);
  if (tabs === null) return;
  const name = tabs.names.get(tabId)!;
  const threadKey = sidebarTabThreadKey(thread);
  const context = appAtomRegistry.get(threadRuleContextAtom);
  if (resolveSidebarThreadTabId(thread, tabs.compiled, context) !== tabId) {
    const byRules = resolveRuleTabId(thread, tabs.compiled, context) === tabId;
    const edit = { type: "assign", tabId, threadKeys: [threadKey], byRules } as const;
    if (!(await editSidebarTabs(environmentId, edit))) return;
  }
  releaseThread(threadKey);
  if (appAtomRegistry.get(openSidebarTabAtom).tabId === tabId) return;
  const hide = showToast({
    message: m(msg`Now in the tab ${{ name }}`),
    actionTitle: m(msg({ context: "button, opens the tab that a thread went to" })`Show`),
    inSidebar: true,
    onAction: () => selectSidebarTab(tabId),
    onDismiss: () => {},
  });
  setTimeout(hide, NOTICE_MS);
}
