import {
  ForkClientSettingsFields,
  ForkServerSettingsFields,
} from "@t3tools/contracts/forkSettings";
import { mSource } from "gt-react";
import { describe, expect, it } from "vite-plus/test";

import * as ForkSearch from "./forkSettingsSearch";
import featuresDoc from "../../../../../docs/fork/features.md?raw";

import {
  FORK_SETTING_PLACES,
  forkSettingGroupAnchor,
  forkSettingGroups,
  forkSettingsSearchItems,
  type ForkSettingPlace,
} from "./forkSettingsCatalog";
import { FORK_SETTINGS_RESTORE_PATCH } from "./forkSettingsRestore";
import {
  isSettingsSearchItemOnPlatform,
  SETTINGS_SEARCH_ITEMS,
  searchSettings,
  type SettingsSearchItem,
  type SettingsSearchItemId,
} from "./settingsSearch";

// Fork: a new fork setting must show in its proper place, on Settings > Fork, in search, and
// reset with Restore defaults. docs/fork/operations.md "Change the fork" names these places.

type ForkSettingKey = keyof typeof ForkClientSettingsFields | keyof typeof ForkServerSettingsFields;

/**
 * The search id of the Fork page row of each fork setting, or the reason that it has no row.
 * A new key fails typecheck here first.
 */
const FORK_PAGE_ROWS: Record<
  ForkSettingKey,
  SettingsSearchItemId | { readonly notListed: string }
> = {
  restoreWorktreesOnResume: "restore-worktrees-on-resume",
  autoSettleWaitsForBackgroundCommands: "auto-settle-waits-for-background-commands",
  worktreeArtifactsAfterDays: "worktree-artifact-eviction",
  toolOutputTruncateAfterDays: "tool-output-retention",
  toolOutputClearAfterDays: "tool-output-clear",
  inAppNotificationSeconds: "in-app-notification-seconds",
  inAppNotificationCompletions: "in-app-notification-completions",
  inAppNotificationAttentionStays: "in-app-notification-attention-stays",
  inAppNotificationClosesOnOpen: "in-app-notification-closes-on-open",
  terminalAppShortcutsFirst: "terminal-app-shortcuts-first",
  currentProjectTerminalOpensThread: "current-project-terminal-opens-thread",
  appToggleShortcuts: "app-toggle-shortcuts",
  backgroundWorkDetails: "background-work-details",
  messagePins: "message-pins",
  forkChangelogEnabled: "fork-changelog",
  installedAppEnabled: "installed-app",
  webPushEnabled: "web-push",
  pullRequestFilters: "pull-request-filters",
  sidebarFilters: { notListed: "The sidebar Filter menu sets it." },
  sidebarMiddleClickToSettle: "sidebar-middle-click-settle",
  sidebarTabsEnabled: "sidebar-tabs",
  sidebarTabSingleThreadOpens: "sidebar-tab-single-thread",
  upNextEnabled: "up-next",
  upNextTabs: "up-next-tabs",
  upNextThreadKeys: "up-next-thread-keys",
  keyboardFocusLevels: "keyboard-focus-levels",
  focusLevelHighlight: "focus-level-highlight",
  tooltipShortcuts: "tooltip-shortcuts",
  tooltipShortcutLimit: "tooltip-shortcut-limit",
  backForwardButtons: "back-forward-buttons",
  brandingHidden: "branding-hidden",
  rememberBackForwardHistory: "remember-back-forward-history",
  restartReconnectWarningGrace: "restart-reconnect-warning-grace",
  settingsFind: "settings-find",
  worktreePathTemplate: "storage-worktree-path-template",
  recoverInterruptedTurns: "recover-interrupted-turns",
  recoverInterruptedTurnsMessage: "recover-interrupted-turns",
  recoverInterruptedTurnsSubagentMessage: "recover-interrupted-turns",
  instanceRollover: "instance-rollover",
  forkUpdateMode: "fork-update-mode",
  blockBackgroundNetwork: "block-background-network",
  backgroundNetworkOverrides: "block-background-network",
  globalScripts: "global-scripts",
  pinnedGlobalScriptIds: { notListed: "The pin buttons of the scripts set it." },
  pinnedSkills: { notListed: "The pin action in the composer's `$` menu sets it." },
  pinnedProjectScriptIds: { notListed: "The pin buttons of the scripts set it." },
  pinnedMessages: { notListed: "The pin buttons of messages set it." },
  agentSessionImportWindowDays: "agent-session-import-window",
  agentSessionImportMaxMessages: "agent-session-import-max-messages",
  pullRequestWatchRemarkFilter: "pull-request-watch-roles",
  preferOriginRemote: "prefer-origin-remote",
  threadAddressing: "thread-addressing",
  threadCardLayouts: "thread-card-layout",
  providerTypeIcons: { notListed: "The icon picker of a provider account sets it." },
  sidebarTabs: { notListed: "Content that the user builds in the sidebar." },
  upNextRules: "up-next-rows",
  upNextMarks: { notListed: "The next key and the Later button set it." },
  keybindingSync: "keybinding-sync",
  environmentLabelFromMachineMap: "environment-label-from-machine-map",
  kitshnMcpOAuthAddress: "kitshn-mcp-oauth-address",
  previewLocalServerGroups: "preview-local-server-groups",
  mobilePublishedThemes: "mobile-published-themes",
  mobileNewThreadProject: "mobile-new-thread-project",
  mobileMessagePins: "mobile-message-pins",
  mobileSidebarTabs: "mobile-sidebar-tabs",
  mobileWarmRecentChats: "mobile-warm-recent-chats",
  terminalThreads: "terminal-threads",
  terminalHistoryLines: "terminal-history",
  terminalHistoryMegabytes: "terminal-history",
  terminalKeyMappings: "terminal-key-mappings",
  terminalThreadFontSizeMin: "terminal-thread-font-limits",
  terminalThreadFontSizeMax: "terminal-thread-font-limits",
};

/** The settings that Restore defaults keeps, with the reason. */
const KEPT_BY_RESTORE: Partial<Record<ForkSettingKey, string>> = {
  toolOutputTruncateAfterDays:
    "It deletes output. Restore sends defaults to every selected machine, so it would turn deletion on where the owner turned it off.",
  toolOutputClearAfterDays:
    "It deletes output. Restore sends defaults to every selected machine, so it would turn deletion on where the owner turned it off.",
  globalScripts: "User data, like project scripts.",
  pinnedGlobalScriptIds: "User data, like project scripts.",
  pinnedSkills: "User data, like project scripts.",
  pinnedProjectScriptIds: "User data, like project scripts.",
  pinnedMessages: "User data, like project scripts.",
  instanceRollover:
    "The groups are content that the user built, and name instances of one machine.",
  sidebarTabs: "Content that the user built, like keybindings.",
  upNextRules: "Content that the user built, like keybindings.",
  upNextMarks: "User data, like message pins.",
  threadCardLayouts: "Content that the user built, like keybindings.",
  providerTypeIcons: "Content that the user chose, like the icon of an account.",
  kitshnMcpOAuthAddress: "Access, like tunnel pairing: the owner sets up its Access bypass.",
};

const forkSettingKeys = [
  ...Object.keys(ForkClientSettingsFields),
  ...Object.keys(ForkServerSettingsFields),
] as ReadonlyArray<ForkSettingKey>;

/** The heading anchors of docs/fork/features.md, as GitHub makes them. */
function featuresDocAnchors(): ReadonlySet<string> {
  const keep = (char: string) =>
    (char >= "a" && char <= "z") || (char >= "0" && char <= "9") || char === " " || char === "-";
  return new Set(
    featuresDoc
      .split("\n")
      .filter((line) => line.startsWith("## "))
      .map((line) => [...line.slice(3).toLowerCase()].filter(keep).join("").replaceAll(" ", "-")),
  );
}

describe("fork settings registration", () => {
  it("marks every fork search item: FORK_SEARCH_ITEMS holds each item list", () => {
    const lists = Object.entries(ForkSearch).filter(
      ([name, value]) =>
        name.endsWith("_ITEMS") && name !== "FORK_SEARCH_ITEMS" && Array.isArray(value),
    );
    const marked = new Set(ForkSearch.FORK_SEARCH_ITEMS.map((item) => item.id));
    const unmarked = lists.flatMap(([, items]) =>
      (items as ReadonlyArray<{ readonly id: string }>)
        .map((item) => item.id)
        .filter((id) => !marked.has(id)),
    );
    expect(lists.length).toBeGreaterThan(0);
    expect(unmarked).toEqual([]);
  });

  it("links the fork marker of each group to its section in docs/fork/features.md", () => {
    const anchors = featuresDocAnchors();
    const missing = forkSettingGroups
      .map((group) => `${group.title}: #${forkSettingGroupAnchor(group)}`)
      .filter((label) => !anchors.has(label.slice(label.indexOf("#") + 1)));
    expect(missing).toEqual([]);
  });

  it("lists each fork setting on Settings > Fork", () => {
    const catalogIds = new Set<string>(
      forkSettingGroups.flatMap((group) => group.entries.flatMap((entry) => entry.ids)),
    );
    const missing = forkSettingKeys.flatMap((key) => {
      const row = FORK_PAGE_ROWS[key];
      if (row === undefined) {
        return [
          `${key}: add it to FORK_PAGE_ROWS in apps/web/src/components/settings/forkSettingsRegistration.test.ts`,
        ];
      }
      if (typeof row !== "string" || catalogIds.has(row)) return [];
      return [
        `${key}: add "${row}" to FORK_SETTING_GROUPS in apps/web/src/components/settings/forkSettingsCatalog.ts`,
      ];
    });
    expect(missing).toEqual([]);
  });

  it("puts each terminal setting on Settings > Terminal", () => {
    const misplaced = forkSettingKeys.flatMap((key) => {
      const row = FORK_PAGE_ROWS[key];
      if (typeof row !== "string" || !key.toLowerCase().includes("terminal")) return [];
      const item = SETTINGS_SEARCH_ITEMS.find((candidate) => candidate.id === row);
      return item?.to === "/settings/terminal" ? [] : [`${key}: ${row} leads to ${item?.to}`];
    });
    expect(misplaced).toEqual([]);
  });

  it("resets or deliberately keeps each fork setting on Restore defaults", () => {
    const missing = forkSettingKeys
      .filter((key) => !(key in FORK_SETTINGS_RESTORE_PATCH) && KEPT_BY_RESTORE[key] === undefined)
      .map(
        (key) =>
          `${key}: add it to FORK_RESTORED_SETTINGS in apps/web/src/components/settings/forkSettingsRestore.ts`,
      );
    expect(missing).toEqual([]);
  });

  it("gives each fork setting one place outside the Fork page, where its search result opens", () => {
    const entries = forkSettingGroups.flatMap((group) => group.entries);
    const problems = forkSettingKeys.flatMap((key) => {
      const row = FORK_PAGE_ROWS[key];
      if (typeof row !== "string") return [];
      const owners = entries.filter((entry) => (entry.ids as ReadonlyArray<string>).includes(row));
      if (owners.length !== 1) return [`${key}: "${row}" is in ${owners.length} catalog entries`];
      const [entry] = owners;
      if (entry === undefined || !("place" in entry)) return [`${key}: its entry has no place`];
      const place = FORK_SETTING_PLACES[entry.place];
      if ((place.to as string) === "/settings/fork") return [`${key}: its place is the Fork page`];
      return entry.ids.flatMap((id) => {
        const item = searchItem(id);
        return item.to === place.to
          ? []
          : [`${key}: search opens "${id}" on ${item.to}, but its place is on ${place.to}`];
      });
    });
    expect(problems).toEqual([]);
  });

  // A Fork page entry shows only while each of its ids is on the platform.
  it("hides no catalog entry by an id that the platform hides", () => {
    const hidden = forkSettingGroups.flatMap((group) =>
      group.entries.flatMap((entry) => {
        const shown = entry.ids.map((id) => isSettingsSearchItemOnPlatform(searchItem(id), ""));
        return shown.includes(true) && shown.includes(false) ? [entry.ids.join(", ")] : [];
      }),
    );
    expect(hidden).toEqual([]);
  });

  it("renders each place from exactly one slot", () => {
    const sources = Object.values(
      import.meta.glob<string>(["../**/*.tsx", "!../**/*.test.tsx"], {
        query: "?raw",
        import: "default",
        eager: true,
      }),
    );
    const counts = (Object.keys(FORK_SETTING_PLACES) as ForkSettingPlace[]).map((place) => [
      place,
      sources.reduce((count, source) => count + source.split(`place="${place}"`).length - 1, 0),
    ]);
    expect(counts.filter(([, count]) => count !== 1)).toEqual([]);
  });

  it("finds each fork row in search at its place and on the Fork page", () => {
    const items = [...SETTINGS_SEARCH_ITEMS, ...forkSettingsSearchItems(SETTINGS_SEARCH_ITEMS)];
    const missing = forkSettingGroups.flatMap((group) =>
      group.entries.flatMap((entry) =>
        "place" in entry
          ? entry.ids.flatMap((id) => {
              const item = searchItem(id);
              // Tests run outside the desktop app, where search drops desktop-only rows.
              if (!isSettingsSearchItemOnPlatform(item, "")) return [];
              const results = searchSettings(mSource(item.title), items);
              const found =
                results.some(
                  (result) => result.id === id && result.to === FORK_SETTING_PLACES[entry.place].to,
                ) &&
                results.some(
                  (result) => result.id === `fork-${id}` && result.to === "/settings/fork",
                );
              return found ? [] : [id];
            })
          : [],
      ),
    );
    expect(missing).toEqual([]);
  });
});

function searchItem(id: string): SettingsSearchItem {
  const item = (SETTINGS_SEARCH_ITEMS as ReadonlyArray<SettingsSearchItem>).find(
    (candidate) => candidate.id === id,
  );
  if (item === undefined) throw new Error(`No settings search item "${id}".`);
  return item;
}
