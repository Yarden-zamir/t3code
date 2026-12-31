/**
 * Fork settings. `settings.ts` spreads these fields into the upstream settings schemas, so the
 * upstream file keeps one line per schema and an upstream merge does not conflict with them.
 */
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import {
  IsoDateTime,
  MessageId,
  ProjectId,
  ThreadId,
  TrimmedNonEmptyString,
  TrimmedString,
} from "./baseSchemas.ts";
import { ProviderTypeIcons, ProviderTypeIconsPatch } from "./forkProviderTypeIcons.ts";
import { InstanceRolloverSettings, InstanceRolloverSettingsPatch } from "./forkInstanceRollover.ts";
import {
  managedPolicyAllowsConnect,
  type ManagedPolicyClient,
  type ManagedUpdatesMode,
} from "./managedPolicy.ts";
import { ProjectScript } from "./project.ts";
import { PullRequestAuthorAssociation } from "./pullRequest.ts";
import { moveLegacySidebarTabKeys, SidebarTabs } from "./sidebarTabs.ts";
import { UpNextRules, UpNextTabs, UpNextThreadKeys } from "./forkUpNext.ts";
import { StoredThreadCardLayout, ThreadCardLayouts } from "./slotLayout.ts";

// The exports list of this package is at its limit of fork lines.
export * from "./forkProviderTypeIcons.ts";

/** Fork: the most pinned messages that one environment keeps. */
export const MESSAGE_PINS_MAX = 200;
/** Fork: the longest message excerpt that a pin keeps. */
export const MESSAGE_PIN_EXCERPT_MAX = 160;

/**
 * Fork: a pinned message. The excerpt and the thread title are copies from the time of the pin,
 * so a list of pins shows them without a load of each thread, also for an archived thread.
 */
export const MessagePin = Schema.Struct({
  threadId: ThreadId,
  messageId: MessageId,
  pinnedAt: IsoDateTime,
  excerpt: Schema.String.check(Schema.isMaxLength(MESSAGE_PIN_EXCERPT_MAX)),
  threadTitle: Schema.String,
});
export type MessagePin = typeof MessagePin.Type;

/** Fork: the pinned messages of an environment, by `messagePinKey`. */
export const PinnedMessages = Schema.Record(Schema.String, MessagePin).check(
  Schema.isMaxProperties(MESSAGE_PINS_MAX),
);
export type PinnedMessages = typeof PinnedMessages.Type;

/**
 * Fork: the fields of the `sidebarFilters` client setting. The project filter is per device UI
 * state (`sidebarProjectScopeKeys`), because the draft project and the route reveal read it.
 */
export const SidebarFilterField = Schema.Literals(["owner", "machine", "model", "branch"]);
export type SidebarFilterField = typeof SidebarFilterField.Type;

/**
 * Fork: one sidebar filter. "is" shows only the threads with one of `values`, and "is_not" hides
 * them. Empty `values` filters nothing. The empty string stands for "none", such as a project
 * without a repository owner. A `model` value is `<providerInstanceId>:<model>`.
 */
export const SidebarFilter = Schema.Struct({
  field: SidebarFilterField,
  operator: Schema.Literals(["is", "is_not"]),
  values: Schema.Array(Schema.String),
});
export type SidebarFilter = typeof SidebarFilter.Type;

const LegacySidebarOwnerFilter = Schema.Struct({
  operator: Schema.Literals(["is", "is_not"]).pipe(
    Schema.withDecodingDefault(Effect.succeed("is" as const)),
  ),
  owners: Schema.Array(Schema.NullOr(TrimmedNonEmptyString)).pipe(
    Schema.withDecodingDefault(Effect.succeed([])),
  ),
});
const decodeLegacySidebarOwnerFilter = Schema.decodeUnknownOption(LegacySidebarOwnerFilter);

/**
 * Fork: the stored settings with the old `sidebarOwnerFilter` moved into `sidebarFilters`, once.
 * A value under the new key wins, and the old key goes either way. Null when the old key is not
 * present, so a caller writes only after a move.
 */
export function moveLegacySidebarOwnerFilter(
  values: Readonly<Record<string, unknown>>,
): Record<string, unknown> | null {
  if (!Object.hasOwn(values, "sidebarOwnerFilter")) return null;
  const { sidebarOwnerFilter: legacy, ...rest } = values;
  if (Object.hasOwn(rest, "sidebarFilters")) return rest;
  const decoded = decodeLegacySidebarOwnerFilter(legacy);
  if (Option.isNone(decoded) || decoded.value.owners.length === 0) return rest;
  const { operator, owners } = decoded.value;
  return {
    ...rest,
    sidebarFilters: [{ field: "owner", operator, values: owners.map((owner) => owner ?? "") }],
  };
}

/**
 * Fork: the stored client settings with every renamed fork key moved, or null when none moved.
 * The web app and the desktop app run it before they decode the settings.
 */
export function moveLegacyForkClientSettingKeys(
  values: Readonly<Record<string, unknown>>,
): Record<string, unknown> | null {
  const tabsMoved = moveLegacySidebarTabKeys("client", values);
  return moveLegacySidebarOwnerFilter(tabsMoved ?? values) ?? tabsMoved;
}
export const MIN_TOOLTIP_SHORTCUT_LIMIT = 1;
export const MAX_TOOLTIP_SHORTCUT_LIMIT = 9;
/** How many keys of one control its tooltip shows before "+N". */
export const TooltipShortcutLimit = Schema.Int.check(
  Schema.isBetween({ minimum: MIN_TOOLTIP_SHORTCUT_LIMIT, maximum: MAX_TOOLTIP_SHORTCUT_LIMIT }),
);

export const MIN_IN_APP_NOTIFICATION_SECONDS = 1;
export const MAX_IN_APP_NOTIFICATION_SECONDS = 300;
/** How long an in-app thread notification stays on screen while the app has focus. */
export const InAppNotificationSeconds = Schema.Int.check(
  Schema.isBetween({
    minimum: MIN_IN_APP_NOTIFICATION_SECONDS,
    maximum: MAX_IN_APP_NOTIFICATION_SECONDS,
  }),
);

export const MAX_TERMINAL_KEY_MAPPINGS = 64;
/**
 * Fork: a key that a terminal sends as the bytes in `send`, in place of its own encoding. `key`
 * uses the keybinding syntax, such as `cmd+z`. `send` uses escape notation: `\e`, `\xNN`,
 * `\uNNNN`, `\r`, `\n`, `\t` and `\\`. `\xNN` is the character U+00NN, which the terminal sends
 * as UTF-8, so a value from 0x80 up becomes two bytes. A mapping applies in every terminal.
 */
export const TerminalKeyMapping = Schema.Struct({
  key: TrimmedNonEmptyString.check(Schema.isMaxLength(32)),
  send: Schema.String.check(Schema.isNonEmpty(), Schema.isMaxLength(64)),
});
export type TerminalKeyMapping = typeof TerminalKeyMapping.Type;

export const MIN_TERMINAL_THREAD_FONT_LIMIT = 6;
export const MAX_TERMINAL_THREAD_FONT_LIMIT = 48;
/** The smallest and largest font size that the zoom keys of a terminal thread reach, in points. */
export const TerminalThreadFontLimit = Schema.Int.check(
  Schema.isBetween({
    minimum: MIN_TERMINAL_THREAD_FONT_LIMIT,
    maximum: MAX_TERMINAL_THREAD_FONT_LIMIT,
  }),
);

export const MIN_TERMINAL_HISTORY_LINES = 500;
export const MAX_TERMINAL_HISTORY_LINES = 200_000;
export const TerminalHistoryLines = Schema.Int.check(
  Schema.isBetween({ minimum: MIN_TERMINAL_HISTORY_LINES, maximum: MAX_TERMINAL_HISTORY_LINES }),
);
export const MIN_TERMINAL_HISTORY_MEGABYTES = 1;
export const MAX_TERMINAL_HISTORY_MEGABYTES = 256;
export const TerminalHistoryMegabytes = Schema.Int.check(
  Schema.isBetween({
    minimum: MIN_TERMINAL_HISTORY_MEGABYTES,
    maximum: MAX_TERMINAL_HISTORY_MEGABYTES,
  }),
);

export const MIN_AGENT_SESSION_IMPORT_WINDOW_DAYS = 1;
export const MAX_AGENT_SESSION_IMPORT_WINDOW_DAYS = 3650;
/** How far back recent Claude Code and Codex sessions are offered for import. */
export const AgentSessionImportWindowDays = Schema.Int.check(
  Schema.isBetween({
    minimum: MIN_AGENT_SESSION_IMPORT_WINDOW_DAYS,
    maximum: MAX_AGENT_SESSION_IMPORT_WINDOW_DAYS,
  }),
);
export type AgentSessionImportWindowDays = typeof AgentSessionImportWindowDays.Type;
const DEFAULT_AGENT_SESSION_IMPORT_WINDOW_DAYS: AgentSessionImportWindowDays = 30;
export const MIN_AGENT_SESSION_IMPORT_MAX_MESSAGES = 1;
// The scanner's 32 MiB selected-history budget still bounds memory above this cap.
export const MAX_AGENT_SESSION_IMPORT_MAX_MESSAGES = 10_000;
/** Newest messages kept per imported session; the first user message is always kept. */
export const AgentSessionImportMaxMessages = Schema.Int.check(
  Schema.isBetween({
    minimum: MIN_AGENT_SESSION_IMPORT_MAX_MESSAGES,
    maximum: MAX_AGENT_SESSION_IMPORT_MAX_MESSAGES,
  }),
);
export type AgentSessionImportMaxMessages = typeof AgentSessionImportMaxMessages.Type;
export const DEFAULT_AGENT_SESSION_IMPORT_MAX_MESSAGES: AgentSessionImportMaxMessages = 200;

/**
 * Fork: which pull request remarks wake an agent that watches the pull request. With no roles
 * and no logins, a remark wakes the agent unless the server's own account wrote it.
 */
export const PullRequestWatchRemarkFilter = Schema.Struct({
  /**
   * Repository roles whose remarks wake the agent, as the host reports them. A remark from one of
   * these roles or from `authorLogins` wakes the agent; with either list set, the own-account
   * rule does not apply. A remark without a reported role counts only through `authorLogins`.
   */
  authorAssociations: Schema.Array(PullRequestAuthorAssociation).pipe(
    Schema.withDecodingDefault(Effect.succeed([])),
  ),
  /** Logins whose remarks wake the agent whatever their role, compared without case. */
  authorLogins: Schema.Array(TrimmedNonEmptyString).pipe(
    Schema.withDecodingDefault(Effect.succeed([])),
  ),
  /** Text that marks an agent's remark, such as `<!-- agent -->`. A remark with it never wakes. */
  agentMarker: TrimmedString.pipe(Schema.withDecodingDefault(Effect.succeed(""))),
});
export type PullRequestWatchRemarkFilter = typeof PullRequestWatchRemarkFilter.Type;

export const ForkClientSettingsFields = {
  /** Fork: a focused terminal hands keys that match an app keybinding to the app first. */
  terminalAppShortcutsFirst: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  /**
   * Fork: global shortcuts that show or hide the desktop app, as Electron accelerators such as
   * `F17`. Plain strings, so one bad entry cannot make the whole settings document unreadable;
   * the desktop app skips an entry that Electron rejects.
   */
  appToggleShortcuts: Schema.Array(TrimmedNonEmptyString).pipe(
    Schema.withDecodingDefault(Effect.succeed([])),
  ),
  /** Fork: background work status icons open a details popover; their descriptions render markdown links. */
  backgroundWorkDetails: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),
  /** Fork: pin buttons on messages, and the lists of pins in thread details and the sidebar. */
  messagePins: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  /** Fork: the "Scroll to message" pill at the top of a chat. Its keys work without it. */
  scrollToMessage: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),
  /** Fork: a changelog of fork releases, upstream changes and the merge agent pull request from the update UI. */
  forkChangelogEnabled: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),
  /**
   * Fork: the web app registers a service worker for the installed app (`apps/web/public/sw.js`):
   * an offline page, notifications on Android and iOS, and the badge on the app icon.
   */
  installedAppEnabled: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),
  /**
   * Fork: with the installed app on and system notifications allowed, this browser subscribes to
   * Web Push on each connected server, so thread notifications arrive while the app is closed.
   */
  webPushEnabled: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),
  /**
   * Fork: pull request filters. A filter by repository owner (`repositoryOwnerOf`) on the pull
   * request page and in the sidebar, and the active pull request filters as chips above the list.
   * Remove a part when upstream T3 Code ships its own owner filter or active-filter chips.
   */
  pullRequestFilters: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),
  /**
   * Fork: the sidebar filters, at most one per field. The owner filter applies only while
   * `pullRequestFilters` is on.
   */
  sidebarFilters: Schema.Array(SidebarFilter).pipe(Schema.withDecodingDefault(Effect.succeed([]))),
  /**
   * Fork: sidebar tabs above the sidebar list, on this device. A thread lives in the tab that the
   * user assigned it to, else in the first tab whose rules match it, else in the default tab. The
   * tabs are the server setting `sidebarTabs`.
   */
  sidebarTabsEnabled: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  /** Fork: Up next, one list of the threads that want the user. The next key follows it. */
  upNextEnabled: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  upNextTabs: UpNextTabs.pipe(Schema.withDecodingDefault(Effect.succeed("first" as const))),
  upNextThreadKeys: UpNextThreadKeys.pipe(
    Schema.withDecodingDefault(Effect.succeed("sidebar" as const)),
  ),
  /** While Up next is on, a thread waits until the user decides, also after they read it. */
  upNextIgnoresRead: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),
  /** Pinned threads come before all others of their tab, whatever their row. */
  upNextPinnedFirst: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),
  /** Middle-click on the body of a sidebar thread row runs its Settle action. */
  sidebarMiddleClickToSettle: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),
  /** Fork: a click on a tab with one thread opens that thread. */
  sidebarTabSingleThreadOpens: Schema.Boolean.pipe(
    Schema.withDecodingDefault(Effect.succeed(false)),
  ),
  /**
   * Fork: focus levels. Escape moves focus from the composer to the timeline, then to the
   * sidebar. Arrow keys move a cursor in the timeline and the sidebar. Off by default, because
   * these keys change what Escape, arrows, `mod+f` and digits do today.
   */
  keyboardFocusLevels: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  /** Fork: a short outline fade on the screen area that takes focus: composer, timeline, sidebar or right panel. */
  focusLevelHighlight: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),
  /** Fork: control tooltips show the keys of the control as chips, such as "Stash ⌘S". */
  tooltipShortcuts: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),
  /** Fork: the most keys one tooltip shows; more show as "+N". */
  tooltipShortcutLimit: TooltipShortcutLimit.pipe(Schema.withDecodingDefault(Effect.succeed(4))),
  /** Fork: the smallest font size that the zoom keys of a terminal thread reach. */
  terminalThreadFontSizeMin: TerminalThreadFontLimit.pipe(
    Schema.withDecodingDefault(Effect.succeed(8)),
  ),
  /** Fork: the largest font size that the zoom keys of a terminal thread reach. */
  terminalThreadFontSizeMax: TerminalThreadFontLimit.pipe(
    Schema.withDecodingDefault(Effect.succeed(24)),
  ),
  /** Fork: keys that every terminal sends as fixed bytes. See `TerminalKeyMapping`. */
  terminalKeyMappings: Schema.Array(TerminalKeyMapping)
    .check(Schema.isMaxLength(MAX_TERMINAL_KEY_MAPPINGS))
    .pipe(Schema.withDecodingDefault(Effect.succeed([]))),
  /**
   * Fork: "New terminal thread in current project" makes the terminal thread at once, like the
   * enlarge button of a terminal draft. Off, because the thread shows before a command runs.
   */
  currentProjectTerminalOpensThread: Schema.Boolean.pipe(
    Schema.withDecodingDefault(Effect.succeed(false)),
  ),
  /** Fork: back and forward buttons next to the sidebar toggle in the title bar. Off, because it changes the title bar. */
  backForwardButtons: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  /** Fork: hides the T3 Code wordmark in the sidebar and the environment pill. */
  brandingHidden: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  /**
   * Fork: the desktop app keeps the back history after a restart, and back and forward skip
   * threads and drafts that no longer exist. Off, because it changes what back does.
   */
  rememberBackForwardHistory: Schema.Boolean.pipe(
    Schema.withDecodingDefault(Effect.succeed(false)),
  ),
  /**
   * Fork: right after the app starts, the composer waits longer before it warns that a server
   * is reconnecting. Off by default, because it delays an existing warning.
   */
  restartReconnectWarningGrace: Schema.Boolean.pipe(
    Schema.withDecodingDefault(Effect.succeed(false)),
  ),
  /**
   * Fork: `settings.find` (`mod+f` by default) opens a find box that filters the rows of the open
   * Settings page. Off by default, because it takes `mod+f` from the search of all settings.
   */
  settingsFind: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  /** Fork: how long an in-app thread notification shows. 5 is the toast default. */
  inAppNotificationSeconds: InAppNotificationSeconds.pipe(
    Schema.withDecodingDefault(Effect.succeed(5)),
  ),
  /** Fork: a thread that finishes shows an in-app notification. Off shows only threads that need you. */
  inAppNotificationCompletions: Schema.Boolean.pipe(
    Schema.withDecodingDefault(Effect.succeed(true)),
  ),
  /**
   * Fork: a notification that asks for input or approval, or tells of a failure, stays until you
   * close it. Off, because it changes how long these notifications show.
   */
  inAppNotificationAttentionStays: Schema.Boolean.pipe(
    Schema.withDecodingDefault(Effect.succeed(false)),
  ),
  /** Fork: opening a thread closes its in-app notifications. Off, because it changes when they close. */
  inAppNotificationClosesOnOpen: Schema.Boolean.pipe(
    Schema.withDecodingDefault(Effect.succeed(false)),
  ),
};

export const ForkClientSettingsPatchFields = {
  terminalAppShortcutsFirst: Schema.optionalKey(Schema.Boolean),
  appToggleShortcuts: Schema.optionalKey(Schema.Array(TrimmedNonEmptyString)),
  backgroundWorkDetails: Schema.optionalKey(Schema.Boolean),
  messagePins: Schema.optionalKey(Schema.Boolean),
  scrollToMessage: Schema.optionalKey(Schema.Boolean),
  forkChangelogEnabled: Schema.optionalKey(Schema.Boolean),
  installedAppEnabled: Schema.optionalKey(Schema.Boolean),
  webPushEnabled: Schema.optionalKey(Schema.Boolean),
  pullRequestFilters: Schema.optionalKey(Schema.Boolean),
  sidebarFilters: Schema.optionalKey(Schema.Array(SidebarFilter)),
  sidebarTabsEnabled: Schema.optionalKey(Schema.Boolean),
  upNextEnabled: Schema.optionalKey(Schema.Boolean),
  upNextTabs: Schema.optionalKey(UpNextTabs),
  upNextThreadKeys: Schema.optionalKey(UpNextThreadKeys),
  upNextIgnoresRead: Schema.optionalKey(Schema.Boolean),
  upNextPinnedFirst: Schema.optionalKey(Schema.Boolean),
  sidebarMiddleClickToSettle: Schema.optionalKey(Schema.Boolean),
  sidebarTabSingleThreadOpens: Schema.optionalKey(Schema.Boolean),
  keyboardFocusLevels: Schema.optionalKey(Schema.Boolean),
  focusLevelHighlight: Schema.optionalKey(Schema.Boolean),
  tooltipShortcuts: Schema.optionalKey(Schema.Boolean),
  tooltipShortcutLimit: Schema.optionalKey(TooltipShortcutLimit),
  terminalThreadFontSizeMin: Schema.optionalKey(TerminalThreadFontLimit),
  terminalThreadFontSizeMax: Schema.optionalKey(TerminalThreadFontLimit),
  terminalKeyMappings: Schema.optionalKey(
    Schema.Array(TerminalKeyMapping).check(Schema.isMaxLength(MAX_TERMINAL_KEY_MAPPINGS)),
  ),
  currentProjectTerminalOpensThread: Schema.optionalKey(Schema.Boolean),
  backForwardButtons: Schema.optionalKey(Schema.Boolean),
  brandingHidden: Schema.optionalKey(Schema.Boolean),
  rememberBackForwardHistory: Schema.optionalKey(Schema.Boolean),
  restartReconnectWarningGrace: Schema.optionalKey(Schema.Boolean),
  settingsFind: Schema.optionalKey(Schema.Boolean),
  inAppNotificationSeconds: Schema.optionalKey(InAppNotificationSeconds),
  inAppNotificationCompletions: Schema.optionalKey(Schema.Boolean),
  inAppNotificationAttentionStays: Schema.optionalKey(Schema.Boolean),
  inAppNotificationClosesOnOpen: Schema.optionalKey(Schema.Boolean),
};

/**
 * Fork: what "New thread" opens in the mobile app. `picker` shows the project picker, `last`
 * opens a draft in the project of the last new thread on the phone, and `none` opens a draft
 * without a project. A thread link, a share or a prompt link keeps its own project.
 */
/**
 * Fork: the kinds of network contact that T3 Code starts without a user action. The setting
 * `blockBackgroundNetwork` stops all of them; `backgroundNetworkOverrides` changes one kind.
 */
export const BackgroundNetworkContact = Schema.Literals([
  "telemetry",
  "appUpdates",
  "providerUpdates",
  "connect",
  "kitshn",
]);
export type BackgroundNetworkContact = typeof BackgroundNetworkContact.Type;

export const BackgroundNetworkOverride = Schema.Literals(["allow", "block"]);
export type BackgroundNetworkOverride = typeof BackgroundNetworkOverride.Type;

/** A kind without an entry follows `blockBackgroundNetwork`. */
export const BackgroundNetworkOverrides = Schema.Record(
  BackgroundNetworkContact,
  Schema.optionalKey(BackgroundNetworkOverride),
);
export type BackgroundNetworkOverrides = typeof BackgroundNetworkOverrides.Type;

/**
 * The default under the blocking main switch: updates and kitshn on, telemetry and T3 Connect off.
 * kitshn only talks to a local daemon, so it does nothing on a machine without kitshn.
 */
export const RECOMMENDED_BACKGROUND_NETWORK_OVERRIDES: BackgroundNetworkOverrides = {
  appUpdates: "allow",
  providerUpdates: "allow",
  kitshn: "allow",
};

/** True when every kind is blocked by the user's own settings, which the main switch shows. */
export function blocksAllBackgroundNetwork(settings: {
  readonly blockBackgroundNetwork: boolean;
  readonly backgroundNetworkOverrides: BackgroundNetworkOverrides;
}): boolean {
  return BackgroundNetworkContact.literals.every(
    (contact) => !allowsBackgroundNetwork(settings, contact, undefined),
  );
}

/**
 * Fork: every kind blocked by its own entry, so a managed lock of the main switch to `false` cannot
 * reopen one. For settings the server cannot read.
 */
export const BLOCK_EVERY_BACKGROUND_CONTACT = {
  blockBackgroundNetwork: true,
  backgroundNetworkOverrides: Object.fromEntries(
    BackgroundNetworkContact.literals.map((contact) => [contact, "block"]),
  ) as BackgroundNetworkOverrides,
} as const;

/** The settings the main switch writes: block every kind, or go back to the recommended kinds. */
export function backgroundNetworkMainSwitch(blockAll: boolean) {
  return {
    blockBackgroundNetwork: true,
    backgroundNetworkOverrides: blockAll ? {} : RECOMMENDED_BACKGROUND_NETWORK_OVERRIDES,
  } as const;
}

/** The overrides after one kind is set to `blocked`: a kind that matches the main switch follows it. */
export function backgroundNetworkOverridesWith(
  settings: {
    readonly blockBackgroundNetwork: boolean;
    readonly backgroundNetworkOverrides: BackgroundNetworkOverrides;
  },
  contact: BackgroundNetworkContact,
  blocked: boolean,
): BackgroundNetworkOverrides {
  const { [contact]: _previous, ...others } = settings.backgroundNetworkOverrides;
  return blocked === settings.blockBackgroundNetwork
    ? others
    : { ...others, [contact]: blocked ? "block" : "allow" };
}

/** The parts of a managed policy (file or summary) that can block a background contact. */
type BackgroundNetworkPolicy =
  | {
      readonly organization: string;
      readonly limits?:
        | {
            readonly telemetry?: boolean | undefined;
            readonly connect?: boolean | undefined;
            readonly clients?: ReadonlyArray<ManagedPolicyClient> | undefined;
            readonly updates?: { readonly mode: ManagedUpdatesMode } | undefined;
          }
        | undefined;
    }
  | undefined;

type BackgroundNetworkPolicyLimits = NonNullable<NonNullable<BackgroundNetworkPolicy>["limits"]>;

const POLICY_BLOCKS = {
  telemetry: (limits) => limits.telemetry === false,
  appUpdates: (limits) => limits.updates?.mode === "off",
  connect: (limits) => !managedPolicyAllowsConnect({ limits }),
  providerUpdates: () => false,
  kitshn: () => false,
} satisfies Record<BackgroundNetworkContact, (limits: BackgroundNetworkPolicyLimits) => boolean>;

/** The organization whose managed policy blocks `contact`, or undefined when it does not. */
export function backgroundNetworkPolicyBlock(
  policy: BackgroundNetworkPolicy,
  contact: BackgroundNetworkContact,
): string | undefined {
  const limits = policy?.limits;
  return limits !== undefined && POLICY_BLOCKS[contact](limits) ? policy?.organization : undefined;
}

/**
 * Fork: the one rule for every background contact, on the server, the desktop app and clients.
 * A managed policy that blocks `contact` wins over the user setting.
 */
export function allowsBackgroundNetwork(
  settings: {
    readonly blockBackgroundNetwork: boolean;
    readonly backgroundNetworkOverrides: BackgroundNetworkOverrides;
  },
  contact: BackgroundNetworkContact,
  policy: BackgroundNetworkPolicy,
): boolean {
  if (backgroundNetworkPolicyBlock(policy, contact) !== undefined) return false;
  const override = settings.backgroundNetworkOverrides[contact];
  return override === undefined ? !settings.blockBackgroundNetwork : override === "allow";
}

/** Fork: manual installs only on a request; automatic installs the newest release when idle. */
export const ForkUpdateMode = Schema.Literals(["manual", "automatic"]);
export type ForkUpdateMode = typeof ForkUpdateMode.Type;

export const MobileNewThreadProject = Schema.Literals(["picker", "last", "none"]);
export type MobileNewThreadProject = typeof MobileNewThreadProject.Type;

const ToolOutputRetentionDays = Schema.NullOr(
  Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 3650 })),
);
/** Old enough that no one still reads the full output; the preview keeps the gist. */
export const DEFAULT_TOOL_OUTPUT_TRUNCATE_AFTER_DAYS = 14;
/** About three months, like the default usage history. */
export const DEFAULT_TOOL_OUTPUT_CLEAR_AFTER_DAYS = 90;

export const ForkServerSettingsFields = {
  /**
   * Fork worktree lifecycle, "keep" stage: remove ignored build outputs and dependencies of a
   * worktree after this many idle days. Null keeps them. See docs/fork/features.md.
   */
  worktreeArtifactsAfterDays: Schema.NullOr(
    Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 3650 })),
  ).pipe(Schema.withDecodingDefault(Effect.succeed(null))),
  /**
   * Fork history retention: storage cleanup shortens command and tool output of turns that
   * finished this many days ago to a head and tail preview, without inline images. Null keeps it.
   */
  toolOutputTruncateAfterDays: ToolOutputRetentionDays.pipe(
    Schema.withDecodingDefault(Effect.succeed(DEFAULT_TOOL_OUTPUT_TRUNCATE_AFTER_DAYS)),
  ),
  /** Fork history retention: replaces that output with a short note after this many days. */
  toolOutputClearAfterDays: ToolOutputRetentionDays.pipe(
    Schema.withDecodingDefault(Effect.succeed(DEFAULT_TOOL_OUTPUT_CLEAR_AFTER_DAYS)),
  ),
  /**
   * Fork worktree lifecycle, "restore" and "clean" stages: rebuild a missing worktree on resume,
   * and let storage cleanup delete a branch that restore can rebuild.
   */
  restoreWorktreesOnResume: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  /**
   * Fork: auto-settle skips a thread while a background command of its agent runs. Settling
   * stops the provider session, which kills the command and the wake-up it would send.
   */
  autoSettleWaitsForBackgroundCommands: Schema.Boolean.pipe(
    Schema.withDecodingDefault(Effect.succeed(false)),
  ),
  /** Fork: use the joined machine map name as the environment label. `environmentName` wins. */
  environmentLabelFromMachineMap: Schema.Boolean.pipe(
    Schema.withDecodingDefault(Effect.succeed(true)),
  ),
  /**
   * Fork worktree lifecycle, "place" stage: where new worktrees go, such as
   * `{repoDir}/{branchLeaf}`. Empty keeps the `worktreesDirectory` layout. See docs/fork/features.md.
   */
  worktreePathTemplate: TrimmedString.pipe(Schema.withDecodingDefault(Effect.succeed(""))),
  /**
   * Fork: after a restart or crash, send each thread that the restart cut off a
   * recovery message. Unlike `continueThreadsAfterServerUpdate`, this also wakes
   * a thread whose finished turn left background work (native subagents,
   * monitors, background shells) that the restart killed.
   */
  recoverInterruptedTurns: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  /** Fork: the message `recoverInterruptedTurns` sends to a top-level thread. */
  recoverInterruptedTurnsMessage: TrimmedNonEmptyString.pipe(
    Schema.withDecodingDefault(Effect.succeed("Recover and continue")),
  ),
  /** Fork: the message `recoverInterruptedTurns` sends to a delegated child thread. */
  recoverInterruptedTurnsSubagentMessage: TrimmedNonEmptyString.pipe(
    Schema.withDecodingDefault(
      Effect.succeed("Recover and continue. Your parent thread was also restarted."),
    ),
  ),
  /**
   * Fork: "automatic" installs the newest fork release when this machine is idle. The background
   * service and the desktop app both follow it. See docs/fork/features.md "Updates".
   */
  forkUpdateMode: ForkUpdateMode.pipe(
    Schema.withDecodingDefault(Effect.succeed("manual" as const)),
  ),
  /**
   * Fork: stop every network contact that no user action starts (`BackgroundNetworkContact`),
   * except the kinds in `backgroundNetworkOverrides`. By default updates and kitshn are allowed.
   * See docs/fork/features.md "Block background network contact".
   */
  blockBackgroundNetwork: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),
  backgroundNetworkOverrides: BackgroundNetworkOverrides.pipe(
    Schema.withDecodingDefault(Effect.succeed(RECOMMENDED_BACKGROUND_NETWORK_OVERRIDES)),
  ),
  /**
   * Fork: kitshn also exposes this server at `t3-<machine>-mcp.<zone>`, for MCP OAuth clients that
   * use OAuth. The owner configures the protocol paths. The browser opens Kitshn for consent.
   */
  kitshnMcpOAuthAddress: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  /**
   * Scripts available in every project of this environment. They run where a
   * project script runs for the thread: its worktree, else the project root.
   * They live next to project scripts because both run on this host.
   */
  globalScripts: Schema.Array(ProjectScript).pipe(Schema.withDecodingDefault(Effect.succeed([]))),
  /**
   * Pinned script ids in button order. Stored on the server next to the
   * scripts they point at, so every client of this environment shows the
   * same pins and project ids stay environment-local.
   */
  pinnedGlobalScriptIds: Schema.Array(TrimmedNonEmptyString).pipe(
    Schema.withDecodingDefault(Effect.succeed([])),
  ),
  pinnedProjectScriptIds: Schema.Record(ProjectId, Schema.Array(TrimmedNonEmptyString)).pipe(
    Schema.withDecodingDefault(Effect.succeed({})),
  ),
  /**
   * Fork: skill names in button order. The composer and the thread menu send `$<name>`. Not
   * machine-local: the map syncs it, and a client hides a name that the thread's provider lacks.
   */
  pinnedSkills: Schema.Array(TrimmedNonEmptyString).pipe(
    Schema.withDecodingDefault(Effect.succeed([])),
  ),
  /**
   * Fork: pinned messages. Stored on the server, so every client of this environment shows the
   * same pins. The client setting `messagePins` shows them.
   */
  pinnedMessages: PinnedMessages.pipe(Schema.withDecodingDefault(Effect.succeed({}))),
  agentSessionImportWindowDays: AgentSessionImportWindowDays.pipe(
    Schema.withDecodingDefault(Effect.succeed(DEFAULT_AGENT_SESSION_IMPORT_WINDOW_DAYS)),
  ),
  agentSessionImportMaxMessages: AgentSessionImportMaxMessages.pipe(
    Schema.withDecodingDefault(Effect.succeed(DEFAULT_AGENT_SESSION_IMPORT_MAX_MESSAGES)),
  ),
  pullRequestWatchRemarkFilter: PullRequestWatchRemarkFilter.pipe(
    Schema.withDecodingDefault(Effect.succeed({})),
  ),
  /**
   * Fork: a checkout's repository is its `origin` remote before its `upstream` remote. A fork
   * checkout then lists, reads and watches the pull requests of the fork, not of upstream.
   */
  preferOriginRemote: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  /**
   * Fork: thread addresses and app links render as the attached-thread chip and open in T3, each
   * message offers Copy message link, and a thread address from outside T3 Code in a browser tab
   * opens the app (`t3code://threads/...`). A server setting, so the mobile app reads it.
   */
  threadAddressing: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  /** Fork: the icon of each kind of provider. See `providerTypeKey`. */
  providerTypeIcons: ProviderTypeIcons.pipe(Schema.withDecodingDefault(Effect.succeed({}))),
  /** Fork: user-built thread card layouts. See `ThreadCardLayouts`. */
  threadCardLayouts: ThreadCardLayouts.pipe(Schema.withDecodingDefault(Effect.succeed({}))),
  /**
   * Fork: sidebar tabs and their thread assignments. The machine map syncs the value: a
   * change from the sidebar becomes its shared value (MM-411). Clients show the tabs while the
   * client setting `sidebarTabsEnabled` is on.
   */
  sidebarTabs: SidebarTabs.pipe(Schema.withDecodingDefault(Effect.succeed({}))),
  /** Fork: the rows of Up next. The machine map syncs them, like `sidebarTabs`. */
  upNextRules: UpNextRules.pipe(Schema.withDecodingDefault(Effect.succeed({}))),
  /**
   * Fork: the machine map reports and applies the rules of `keybindings.json` as the server
   * setting `keybindings` (`KEYBINDINGS_SETTING_KEY`).
   */
  keybindingSync: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  /**
   * Fork: the preview "Local servers" list also shows local listeners that no T3 terminal owns,
   * in groups: same worktree, same project, then all others. A server setting, because this
   * server reads the process folders and sends the HTTP checks, for every client.
   */
  previewLocalServerGroups: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  /**
   * Fork: the one switch of the Themes feature. The mobile app offers the themes that this server
   * publishes, with their colors and text font, and takes `defaultTheme`. Web and
   * desktop need no switch: the chosen theme carries its style and icons. A server setting, so
   * the machine map syncs it and the mobile app reads it.
   */
  mobilePublishedThemes: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  /** Fork: what "New thread" opens in the mobile app. See `MobileNewThreadProject`. */
  mobileNewThreadProject: MobileNewThreadProject.pipe(
    Schema.withDecodingDefault(Effect.succeed("picker")),
  ),
  /**
   * Fork: the long-press menu of a mobile message offers Pin and Unpin (`pinnedMessages`). A
   * server setting, because the mobile app has no fork client settings.
   */
  mobileMessagePins: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  /** Fork: the home thread list of the mobile app shows the `sidebarTabs` tabs. */
  mobileSidebarTabs: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  /**
   * Fork: after the thread list syncs, the mobile app loads recent threads into its message
   * cache (`forkCacheWarmup.ts`). On by default: it only adds speed, at the cost of an open.
   */
  mobileWarmRecentChats: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),
  /**
   * Fork: terminal threads (`forkTerminalThreads.ts`). A thread whose screen is a terminal. A
   * server setting, because the server starts the shell and writes the shell integration.
   */
  terminalThreads: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  /** Fork: how many lines of output the server keeps for each terminal. */
  terminalHistoryLines: TerminalHistoryLines.pipe(Schema.withDecodingDefault(Effect.succeed(5000))),
  /** Fork: how many megabytes of output the server keeps for each terminal. */
  terminalHistoryMegabytes: TerminalHistoryMegabytes.pipe(
    Schema.withDecodingDefault(Effect.succeed(8)),
  ),
  /**
   * Fork: a thread at a usage limit continues on another instance of its group. Off by default,
   * because it sends a prompt on another account. Read it through `forkInstanceRollover.ts`.
   */
  instanceRollover: InstanceRolloverSettings.pipe(Schema.withDecodingDefault(Effect.succeed({}))),
};

export const ForkServerSettingsPatchFields = {
  worktreeArtifactsAfterDays: Schema.optionalKey(
    Schema.NullOr(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 3650 }))),
  ),
  toolOutputTruncateAfterDays: Schema.optionalKey(ToolOutputRetentionDays),
  toolOutputClearAfterDays: Schema.optionalKey(ToolOutputRetentionDays),
  restoreWorktreesOnResume: Schema.optionalKey(Schema.Boolean),
  autoSettleWaitsForBackgroundCommands: Schema.optionalKey(Schema.Boolean),
  environmentLabelFromMachineMap: Schema.optionalKey(Schema.Boolean),
  worktreePathTemplate: Schema.optionalKey(TrimmedString),
  recoverInterruptedTurns: Schema.optionalKey(Schema.Boolean),
  recoverInterruptedTurnsMessage: Schema.optionalKey(TrimmedNonEmptyString),
  recoverInterruptedTurnsSubagentMessage: Schema.optionalKey(TrimmedNonEmptyString),
  forkUpdateMode: Schema.optionalKey(ForkUpdateMode),
  blockBackgroundNetwork: Schema.optionalKey(Schema.Boolean),
  /** Replaces the saved overrides whole, so a removed override does not come back. */
  backgroundNetworkOverrides: Schema.optionalKey(BackgroundNetworkOverrides),
  /**
   * Blocks or allows one kind against the settings the server holds when it applies the patch, so
   * two quick switches cannot undo each other. Applied after `backgroundNetworkOverrides`.
   */
  setBackgroundNetworkKind: Schema.optionalKey(
    Schema.Struct({ contact: BackgroundNetworkContact, blocked: Schema.Boolean }),
  ),
  kitshnMcpOAuthAddress: Schema.optionalKey(Schema.Boolean),
  globalScripts: Schema.optionalKey(Schema.Array(ProjectScript)),
  pinnedGlobalScriptIds: Schema.optionalKey(Schema.Array(TrimmedNonEmptyString)),
  pinnedSkills: Schema.optionalKey(Schema.Array(TrimmedNonEmptyString)),
  /** Per-project entry replacement: each entry replaces that project's pins and `null` removes them. */
  pinnedProjectScriptIds: Schema.optionalKey(
    Schema.Record(ProjectId, Schema.NullOr(Schema.Array(TrimmedNonEmptyString))),
  ),
  /** Per-pin entry replacement: an entry adds that pin and `null` removes it. */
  pinnedMessages: Schema.optionalKey(
    Schema.Record(Schema.String, Schema.NullOr(MessagePin)).check(
      Schema.isMaxProperties(MESSAGE_PINS_MAX),
    ),
  ),
  agentSessionImportWindowDays: Schema.optionalKey(AgentSessionImportWindowDays),
  agentSessionImportMaxMessages: Schema.optionalKey(AgentSessionImportMaxMessages),
  preferOriginRemote: Schema.optionalKey(Schema.Boolean),
  threadAddressing: Schema.optionalKey(Schema.Boolean),
  keybindingSync: Schema.optionalKey(Schema.Boolean),
  previewLocalServerGroups: Schema.optionalKey(Schema.Boolean),
  mobilePublishedThemes: Schema.optionalKey(Schema.Boolean),
  mobileNewThreadProject: Schema.optionalKey(MobileNewThreadProject),
  mobileMessagePins: Schema.optionalKey(Schema.Boolean),
  mobileSidebarTabs: Schema.optionalKey(Schema.Boolean),
  mobileWarmRecentChats: Schema.optionalKey(Schema.Boolean),
  terminalThreads: Schema.optionalKey(Schema.Boolean),
  terminalHistoryLines: Schema.optionalKey(TerminalHistoryLines),
  terminalHistoryMegabytes: Schema.optionalKey(TerminalHistoryMegabytes),
  instanceRollover: Schema.optionalKey(InstanceRolloverSettingsPatch),
  /** Replaces the saved icons whole, so an icon that one machine resets goes on the others too. */
  providerTypeIcons: Schema.optionalKey(ProviderTypeIconsPatch),
  /** Replaces the saved tabs whole: a merge would keep deleted tabs and assignments. */
  sidebarTabs: Schema.optionalKey(SidebarTabs),
  /** Replaces the rows whole, like `sidebarTabs`. */
  upNextRules: Schema.optionalKey(UpNextRules),
  /** Per surface: a patched layout replaces the saved one, and `null` restores the built-in card. */
  threadCardLayouts: Schema.optionalKey(
    Schema.Struct({
      desktop: Schema.optionalKey(Schema.NullOr(StoredThreadCardLayout)),
      mobile: Schema.optionalKey(Schema.NullOr(StoredThreadCardLayout)),
      extension: Schema.optionalKey(Schema.NullOr(StoredThreadCardLayout)),
    }),
  ),
  /** Merges per field: a patched field replaces the saved one. */
  pullRequestWatchRemarkFilter: Schema.optionalKey(
    Schema.Struct({
      authorAssociations: Schema.optionalKey(Schema.Array(PullRequestAuthorAssociation)),
      authorLogins: Schema.optionalKey(Schema.Array(TrimmedNonEmptyString)),
      agentMarker: Schema.optionalKey(TrimmedString),
    }),
  ),
};
