import {
  DEFAULT_UNIFIED_SETTINGS,
  MAX_AGENT_SESSION_IMPORT_MAX_MESSAGES,
  MAX_AGENT_SESSION_IMPORT_WINDOW_DAYS,
  MIN_AGENT_SESSION_IMPORT_MAX_MESSAGES,
  MIN_AGENT_SESSION_IMPORT_WINDOW_DAYS,
} from "@t3tools/contracts/settings";

import { useGT } from "gt-react";
import { isElectron } from "../../env";
import { useClientSettings } from "../../hooks/useSettings";
import { BackgroundNetworkBlockedNotice } from "./BackgroundNetworkSettings";
import { BoundedIntegerInput } from "./BoundedIntegerInput";
import { ClientSwitchRow, ScopedSettingReset, ScopedSwitchRow } from "./ForkSwitchRow";
import { ScopedSwitch } from "./ScopedSwitch";
import { SettingResetButton, SettingsRow } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";
import { useSettingsScope } from "./SettingsScopeContext";
import { useScopedSettings, useUpdateScopedSettings } from "./useScopedSettings";

/** Fork: `agentSessionImportWindowDays` and `agentSessionImportMaxMessages`. */
export function AgentSessionImportSettingsRows() {
  const searchableSetting = useSearchableSetting();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  return (
    <>
      <SettingsRow
        serverScoped
        settingKeys={["agentSessionImportWindowDays"]}
        {...searchableSetting("agent-session-import-window")}
        description="Claude Code and Codex sessions active within this many days are offered for import."
        resetAction={
          settings.agentSessionImportWindowDays !==
          DEFAULT_UNIFIED_SETTINGS.agentSessionImportWindowDays ? (
            <SettingResetButton
              ariaLabel="Reset session import window to default"
              onClick={() =>
                updateSettings({
                  agentSessionImportWindowDays:
                    DEFAULT_UNIFIED_SETTINGS.agentSessionImportWindowDays,
                })
              }
            />
          ) : null
        }
        control={
          <BoundedIntegerInput
            value={settings.agentSessionImportWindowDays}
            min={MIN_AGENT_SESSION_IMPORT_WINDOW_DAYS}
            max={MAX_AGENT_SESSION_IMPORT_WINDOW_DAYS}
            onCommit={(value) => updateSettings({ agentSessionImportWindowDays: value })}
            aria-label="Days of session history offered for import"
          />
        }
      />
      <SettingsRow
        serverScoped
        settingKeys={["agentSessionImportMaxMessages"]}
        {...searchableSetting("agent-session-import-max-messages")}
        description="Newest messages kept per imported session. The first prompt is always kept."
        resetAction={
          settings.agentSessionImportMaxMessages !==
          DEFAULT_UNIFIED_SETTINGS.agentSessionImportMaxMessages ? (
            <SettingResetButton
              ariaLabel="Reset imported messages per session to default"
              onClick={() =>
                updateSettings({
                  agentSessionImportMaxMessages:
                    DEFAULT_UNIFIED_SETTINGS.agentSessionImportMaxMessages,
                })
              }
            />
          ) : null
        }
        control={
          <BoundedIntegerInput
            value={settings.agentSessionImportMaxMessages}
            min={MIN_AGENT_SESSION_IMPORT_MAX_MESSAGES}
            max={MAX_AGENT_SESSION_IMPORT_MAX_MESSAGES}
            onCommit={(value) => updateSettings({ agentSessionImportMaxMessages: value })}
            aria-label="Messages kept per imported session"
          />
        }
      />
    </>
  );
}

export function MiddleClickToSettleSettingsRow() {
  const gt = useGT();
  return (
    <ScopedSwitchRow
      setting="sidebarMiddleClickToSettle"
      id="sidebar-middle-click-settle"
      description={gt`Middle-click a thread in the sidebar to settle it without opening it.`}
      resetLabel={gt`Reset to default`}
    />
  );
}

/** Fork: `settingsFind`. */
export function SettingsFindSettingsRow() {
  return (
    <ScopedSwitchRow
      setting="settingsFind"
      id="settings-find"
      description="On a Settings page, Find in settings (⌘F or Ctrl+F by default) hides the rows that do not match. / still searches all settings. Off: ⌘F searches all settings."
      resetLabel="Reset find in settings to default"
    />
  );
}

/** Fork: `terminalAppShortcutsFirst`. */
export function TerminalAppShortcutsFirstSettingsRow() {
  return (
    <ScopedSwitchRow
      setting="terminalAppShortcutsFirst"
      id="terminal-app-shortcuts-first"
      description="When the terminal has focus, keys that match an app keybinding run the app command instead of going to the shell."
      label="App shortcuts take priority in terminal"
      resetLabel="Reset app shortcuts in terminal to default"
    />
  );
}

/** Fork: `currentProjectTerminalOpensThread`. */
export function CurrentProjectTerminalOpensThreadSettingsRow() {
  return (
    <ScopedSwitchRow
      setting="currentProjectTerminalOpensThread"
      id="current-project-terminal-opens-thread"
      description="New terminal thread in current project (Shift+click, its shortcut or the command palette) makes the thread at once, like the enlarge button. It shows in the sidebar before you run a command."
      resetLabel="Reset open terminal in current project as a thread to default"
    />
  );
}

/** Fork: `messagePins`. */
export function MessagePinsSettingsRow() {
  return (
    <ScopedSwitchRow
      setting="messagePins"
      id="message-pins"
      description="Pin a message with the pin button next to its copy buttons. Thread details list the pins of the thread. The sidebar lists all pins next to Usage. Every client of an environment shows its pins."
      resetLabel="Reset message pins to default"
    />
  );
}

/** Fork: `scrollToMessage`. */
export function ScrollToMessageSettingsRow() {
  return (
    <ScopedSwitchRow
      setting="scrollToMessage"
      id="scroll-to-message"
      description="A button at the top of a chat goes to the start of the last message from the agent. Its menu goes to your last message or the first unread one."
      resetLabel="Reset scroll to message to default"
    />
  );
}

/** Fork: `backgroundWorkDetails`. */
export function BackgroundWorkDetailsSettingsRow() {
  return (
    <ScopedSwitchRow
      setting="backgroundWorkDetails"
      id="background-work-details"
      description="Click the status icon of a background work notification to see its command and output file. Links in notification descriptions open."
      resetLabel="Reset background work details to default"
    />
  );
}

/** Fork: `restartReconnectWarningGrace` (forkReconnectWarningGrace.ts). */
export function RestartReconnectWarningGraceSettingsRow() {
  return (
    <ScopedSwitchRow
      setting="restartReconnectWarningGrace"
      id="restart-reconnect-warning-grace"
      description="For the first 45 seconds after T3 Code starts, do not warn in the composer that a server is reconnecting. A refused sign-in or an offline device still shows at once."
      resetLabel="Reset quiet reconnect after restart to default"
    />
  );
}

/** Fork: `forkUpdateMode`. The background service and the desktop app follow it. */
export function ForkUpdateModeSettingsRow() {
  const searchableSetting = useSearchableSetting();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  return (
    <SettingsRow
      {...searchableSetting("fork-update-mode")}
      serverScoped
      settingKeys={["forkUpdateMode"]}
      description="Install the newest fork release when no agent or terminal program runs. The desktop app and the background service follow it. Off: only the update button, t3 update or kitshn install-update."
      status={<BackgroundNetworkBlockedNotice contact="appUpdates" />}
      resetAction={
        <ScopedSettingReset setting="forkUpdateMode" label="Reset automatic updates to default" />
      }
      control={
        <ScopedSwitch
          settingKeys={["forkUpdateMode"]}
          checked={settings.forkUpdateMode === "automatic"}
          onCheckedChange={(checked) =>
            updateSettings({ forkUpdateMode: checked ? "automatic" : "manual" })
          }
          aria-label="Automatic updates"
        />
      }
    />
  );
}

/** Fork: `autoSettleWaitsForBackgroundCommands`. */
export function AutoSettleWaitsForBackgroundCommandsSettingsRow() {
  const { connectedEnvironments } = useSettingsScope();
  // Like the upstream auto-settle rows beside it.
  const supportsAutoSettlement =
    connectedEnvironments.length > 0 &&
    connectedEnvironments.every(
      (target) => target.serverConfig?.environment.capabilities.threadAutoSettlement === true,
    );
  if (!supportsAutoSettlement) return null;
  return (
    <ScopedSwitchRow
      setting="autoSettleWaitsForBackgroundCommands"
      id="auto-settle-waits-for-background-commands"
      description="Auto-settle skips a thread while its agent runs a background command, so the command can wake the agent. A command that never ends, such as a dev server, holds it until idle work is released."
      resetLabel="Reset auto-settle waits for background commands to default"
    />
  );
}

/** Fork: `backForwardButtons`, back and forward buttons in the title bar. */
export function BackForwardButtonsSettingsRow() {
  return (
    <ClientSwitchRow
      setting="backForwardButtons"
      id="back-forward-buttons"
      description="Show back and forward buttons next to the sidebar toggle. The keys and the command palette work also without them."
      resetLabel="Reset back and forward buttons to default"
    />
  );
}

/** Fork: `rememberBackForwardHistory`, the desktop app keeps its back history after a restart. */
export function RememberBackForwardHistorySettingsRow() {
  return (
    <ClientSwitchRow
      setting="rememberBackForwardHistory"
      id="remember-back-forward-history"
      description="Back and forward skip threads and drafts that no longer exist. The desktop app also keeps its back history after a restart."
      resetLabel="Reset back and forward history to default"
    />
  );
}

/** Fork: `brandingHidden`, hides the sidebar wordmark and the environment pill. */
export function BrandingHiddenSettingsRow() {
  return (
    <ClientSwitchRow
      setting="brandingHidden"
      id="branding-hidden"
      description="Hides the T3 Code wordmark in the sidebar and the build pill."
      resetLabel="Reset hide T3 branding to default"
    />
  );
}

export function EnvironmentLabelSettingsRow() {
  return (
    <ScopedSwitchRow
      setting="environmentLabelFromMachineMap"
      id="environment-label-from-machine-map"
      description="Use the kitshn map name of this machine for this environment. Name changes on the kitshn map appear without a restart."
      label="Use the kitshn environment name"
      resetLabel="Reset environment name from kitshn to default"
    />
  );
}

/** Fork setting: the service worker of the installed web app. The desktop app does not need it. */
export function InstalledAppSettingsRow() {
  if (isElectron) return null;

  return (
    <ClientSwitchRow
      setting="installedAppEnabled"
      id="installed-app"
      description="For T3 Code installed from the browser (Install app, or Add to Home Screen on iPhone). Shows an offline page, notifications on Android and iPhone, and a count on the app icon. Applies to this browser."
      resetLabel="Reset installed app to default"
    />
  );
}

/** Fork: `keybindingSync`, the keybindings of this machine sync through kitshn. */
export function KeybindingSyncSettingsRow() {
  return (
    <ScopedSwitchRow
      setting="keybindingSync"
      id="keybinding-sync"
      description="kitshn syncs keybindings.json like other settings. A change for all environments becomes the shared value; a change for one environment stays on that machine."
      label="Sync keybindings through kitshn"
      resetLabel="Reset keybinding sync to default"
    />
  );
}

export function PreferOriginRemoteSettingsRow() {
  return (
    <ScopedSwitchRow
      setting="preferOriginRemote"
      id="prefer-origin-remote"
      description="A checkout with an origin and an upstream remote counts as its origin, so pull requests come from your fork. To create pull requests on the fork too, run gh repo set-default in the checkout."
      resetLabel="Reset pull requests from origin to default"
    />
  );
}

/** Fork: `previewLocalServerGroups`, the groups of the browser "Local servers" list. */
export function PreviewLocalServerGroupsSettingsRow() {
  return (
    <ScopedSwitchRow
      setting="previewLocalServerGroups"
      id="preview-local-server-groups"
      description="A new browser tab also lists servers that no T3 terminal started: the thread's worktree first, then its project, then the others. Servers outside every project are not checked."
      resetLabel="Reset all local servers to default"
    />
  );
}

/** Fork: `pullRequestFilters`, the repository owner filter and the active filter chips. */
export function PullRequestFiltersSettingsRow() {
  return (
    <ClientSwitchRow
      setting="pullRequestFilters"
      id="pull-request-filters"
      description="Filter pull requests and sidebar projects by the account or organization that owns their repository. Show the active pull request filters as chips: click is or is not to flip one, or remove it."
      resetLabel="Reset pull request filters to default"
    />
  );
}

/** Fork: `sidebarTabsEnabled` and `sidebarTabSingleThreadOpens`, sidebar tabs. */
export function SidebarTabsSettingsRow() {
  const enabled = useClientSettings((settings) => settings.sidebarTabsEnabled);
  return (
    <>
      <ClientSwitchRow
        setting="sidebarTabsEnabled"
        id="sidebar-tabs"
        description="Put threads in tabs above the sidebar list. Drag a thread onto a tab, or onto the end of the tab bar for a new tab. Rules fill tabs too. kitshn syncs the tabs."
        resetLabel="Reset sidebar tabs to default"
      />
      {enabled ? (
        <ClientSwitchRow
          setting="sidebarTabSingleThreadOpens"
          id="sidebar-tab-single-thread"
          description="A tab with one thread shows that thread, and a click opens it."
          label="Single-thread tabs open the thread"
          resetLabel="Reset single-thread tabs to default"
        />
      ) : null}
    </>
  );
}

/** Fork: `terminalThreads`, threads whose main view is a terminal. */
export function TerminalThreadsSettingsRow() {
  return (
    <ScopedSwitchRow
      setting="terminalThreads"
      id="terminal-threads"
      description="The sidebar and command palette offer New terminal thread, a thread whose view is a terminal. A message from a schedule or an agent is typed into it. A webhook task never types into one."
      resetLabel="Reset terminal threads to default"
    />
  );
}

/** Fork: `threadAddressing`, thread link chips, Copy message link and the desktop app handoff. */
export function ThreadAddressingSettingsRow() {
  return (
    <ScopedSwitchRow
      setting="threadAddressing"
      id="thread-addressing"
      description="Thread links and addresses in chat show as thread chips that open here. Each message offers Copy message link. An address opened from another app opens in the desktop app. Desktop, web and mobile."
      resetLabel="Reset thread addressing to default"
    />
  );
}
