/**
 * Fork RPCs. `rpc.ts` spreads `FORK_WS_METHODS` into `WS_METHODS` and merges `ForkWsRpcGroup`
 * into `WsRpcGroup` before the scope middleware, so the upstream file keeps two hook lines.
 */
import * as Schema from "effect/Schema";
import * as Rpc from "effect/rpc/Rpc";
import * as RpcGroup from "effect/rpc/RpcGroup";
import {
  AuthAccessReadScope,
  AuthEnvironmentMaintainScope,
  AuthOrchestrationReadScope,
  AuthProvidersManageScope,
  AuthSettingsWriteScope,
  AuthSourceControlWriteScope,
  AuthTerminalOperateScope,
  EnvironmentAuthorizationError,
} from "./auth.ts";
import {
  BrowserExtensionClientRecord,
  BrowserExtensionError,
  BrowserExtensionUpdateSettingsRpcInput,
} from "./forkExtension.ts";
import {
  ForkChangelogError,
  ForkReleaseChanges,
  ForkReleaseChangesInput,
  ForkReleaseList,
  ForkUpstreamPending,
} from "./forkChangelog.ts";
import {
  AccountAdded,
  AccountEdit,
  AccountError,
  AccountInput,
  AccountPlan,
  AccountSharing,
  AddAccountInput,
} from "./forkInstanceRollover.ts";
import { ForkLocalListenerList } from "./forkPreview.ts";
import {
  ForkMoveTerminalToThreadError,
  ForkMoveTerminalToThreadInput,
  ForkPrepareDraftWorktreeInput,
  ForkPrepareDraftWorktreeResult,
  ForkUpdateMayInstallInput,
} from "./forkTerminalThreads.ts";
import {
  MachineMapClientState,
  MachineMapShareSettingsInput,
  MachineMapShareSettingsResult,
  MachineMapReadableEnvironment,
  MachineMapRequestError,
} from "./machineMapClient.ts";
import { OrchestrationV2ThreadLaunchError } from "./orchestrationV2.ts";
import {
  StorageRetentionError,
  StorageRetentionPreview,
  StorageRetentionPreviewInput,
  StorageRetentionRunInput,
} from "./forkStorageCleanup.ts";
import { KeybindingsConfigError } from "./keybindings.ts";
import { SaveForAllInput, SaveForAllResult } from "./forkSaveForAll.ts";
import { SidebarTabEdit, SidebarTabEditResult } from "./forkSidebarTabEdit.ts";
import { ServerSettingsError, StorageCleanupReport } from "./settings.ts";
import { ForkRecreateThreadWorktreeInput } from "./forkWorktreeRecreate.ts";
import { WorktreeMcpFailure, WorktreeMcpHandoffResult } from "./worktreeMcp.ts";
import {
  WebPushEndpointInput,
  WebPushError,
  WebPushPublicKey,
  WebPushSubscribeInput,
  WebPushTestResult,
} from "./webPush.ts";
import {
  NativePushDeviceInput,
  NativePushError,
  NativePushRegisterInput,
  NativePushTestResult,
} from "./nativePush.ts";

export const FORK_WS_METHODS = {
  // Fork changelog (fork feature)
  forkChangelogListReleases: "forkChangelog.listReleases",
  forkChangelogReleaseChanges: "forkChangelog.releaseChanges",
  forkChangelogUpstreamPending: "forkChangelog.upstreamPending",

  // Fork: kitshn client state; the method names stay from the machine map.
  machineMapSubscribe: "machineMap.subscribe",
  machineMapShareSettings: "machineMap.shareSettings",
  machineMapSaveForAll: "machineMap.saveForAll",
  machineMapReadableEnvironments: "machineMap.readableEnvironments",
  sidebarTabsEdit: "sidebarTabs.edit",

  // Fork: Web Push (webPush.ts)
  webPushPublicKey: "webPush.publicKey",
  webPushSubscribe: "webPush.subscribe",
  webPushTest: "webPush.test",

  // Fork: native push to the fork Android APK (nativePush.ts)
  nativePushRegister: "nativePush.register",
  nativePushUnregister: "nativePush.unregister",
  nativePushTest: "nativePush.test",

  // Fork: preview local server groups (forkPreview.ts)
  forkPreviewSubscribeLocalListeners: "forkPreview.subscribeLocalListeners",

  // Fork: the new worktree of a draft in Terminal mode (forkTerminalThreads.ts)
  vcsPrepareDraftWorktree: "vcs.prepareDraftWorktree",
  // Fork: a drawer terminal becomes a terminal thread (forkTerminalThreads.ts)
  terminalMoveToThread: "terminal.moveToThread",
  // Fork: desktop "Install when idle" waits for terminal thread programs (forkTerminalThreads.ts)
  forkUpdatesMayInstall: "forkUpdates.mayInstall",
  // Fork: a thread whose worktree folder is gone moves to a new worktree (forkWorktreeRecreate.ts)
  threadRecreateWorktree: "thread.recreateWorktree",

  // Fork: attached browser extensions and their editable settings (forkExtension.ts)
  extensionListAttached: "extension.listAttached",
  extensionUpdateSettings: "extension.updateSettings",
  extensionSubscribeAttached: "extension.subscribeAttached",

  // Fork: history retention dry runs and runs (ForkToolOutputRetention.ts)
  storageRetentionPreview: "storageRetention.preview",
  storageRetentionRun: "storageRetention.run",

  // Fork: the accounts of a provider and their groups (forkInstanceRollover.ts)
  accountsSharing: "accounts.sharing",
  accountsInspect: "accounts.inspect",
  accountsAdd: "accounts.add",
  accountsShare: "accounts.share",
  accountsEdit: "accounts.edit",
} as const;

const forkChangelogError = Schema.Union([ForkChangelogError, EnvironmentAuthorizationError]);
const WsForkChangelogListReleasesRpc = Rpc.make(FORK_WS_METHODS.forkChangelogListReleases, {
  payload: Schema.Struct({}),
  success: ForkReleaseList,
  error: forkChangelogError,
});
const WsForkChangelogReleaseChangesRpc = Rpc.make(FORK_WS_METHODS.forkChangelogReleaseChanges, {
  payload: ForkReleaseChangesInput,
  success: ForkReleaseChanges,
  error: forkChangelogError,
});
const WsForkChangelogUpstreamPendingRpc = Rpc.make(FORK_WS_METHODS.forkChangelogUpstreamPending, {
  payload: Schema.Struct({}),
  success: ForkUpstreamPending,
  error: forkChangelogError,
});

const machineMapError = Schema.Union([MachineMapRequestError, EnvironmentAuthorizationError]);
/** Fork: the local machine map state, again on each change. See `machineMapClient.ts`. */
const WsMachineMapSubscribeRpc = Rpc.make(FORK_WS_METHODS.machineMapSubscribe, {
  payload: Schema.Struct({}),
  success: MachineMapClientState,
  error: machineMapError,
  stream: true,
});
/** Fork: only the local desktop app reports. Other sessions get `desktop-only`. */
/** Fork: older apps share by the names of settings. The server refuses, see `saveForAll`. */
const WsMachineMapShareSettingsRpc = Rpc.make(FORK_WS_METHODS.machineMapShareSettings, {
  payload: MachineMapShareSettingsInput,
  success: MachineMapShareSettingsResult,
  error: machineMapError,
});

const WsMachineMapSaveForAllRpc = Rpc.make(FORK_WS_METHODS.machineMapSaveForAll, {
  payload: SaveForAllInput,
  success: SaveForAllResult,
  error: Schema.Union([ServerSettingsError, KeybindingsConfigError, EnvironmentAuthorizationError]),
});

const WsSidebarTabsEditRpc = Rpc.make(FORK_WS_METHODS.sidebarTabsEdit, {
  payload: SidebarTabEdit,
  success: SidebarTabEditResult,
  error: Schema.Union([ServerSettingsError, EnvironmentAuthorizationError]),
});

/** MM-1907: the environments whose threads the agents of this server can read. */
const WsMachineMapReadableEnvironmentsRpc = Rpc.make(
  FORK_WS_METHODS.machineMapReadableEnvironments,
  {
    payload: Schema.Struct({}),
    success: Schema.Array(MachineMapReadableEnvironment),
    error: machineMapError,
  },
);

const webPushError = Schema.Union([WebPushError, EnvironmentAuthorizationError]);
/** Fork: the key that a browser subscribes with, so that this server can push to it. */
const WsWebPushPublicKeyRpc = Rpc.make(FORK_WS_METHODS.webPushPublicKey, {
  payload: Schema.Struct({}),
  success: WebPushPublicKey,
  error: webPushError,
});
const WsWebPushSubscribeRpc = Rpc.make(FORK_WS_METHODS.webPushSubscribe, {
  payload: WebPushSubscribeInput,
  success: Schema.Struct({}),
  error: webPushError,
});
/** Fork: sends a test notification to one subscription of this server. */
const WsWebPushTestRpc = Rpc.make(FORK_WS_METHODS.webPushTest, {
  payload: WebPushEndpointInput,
  success: WebPushTestResult,
  error: webPushError,
});

const nativePushError = Schema.Union([NativePushError, EnvironmentAuthorizationError]);
/** Fork: saves or replaces the FCM token and the key of one phone on this server. */
const WsNativePushRegisterRpc = Rpc.make(FORK_WS_METHODS.nativePushRegister, {
  payload: NativePushRegisterInput,
  success: Schema.Struct({}),
  error: nativePushError,
});
const WsNativePushUnregisterRpc = Rpc.make(FORK_WS_METHODS.nativePushUnregister, {
  payload: NativePushDeviceInput,
  success: Schema.Struct({}),
  error: nativePushError,
});
/** Fork: sends a test notification to one phone of this server. */
const WsNativePushTestRpc = Rpc.make(FORK_WS_METHODS.nativePushTest, {
  payload: NativePushDeviceInput,
  success: NativePushTestResult,
  error: nativePushError,
});

/** Fork: every local listener that the upstream list leaves out, again on each change. */
const WsForkPreviewSubscribeLocalListenersRpc = Rpc.make(
  FORK_WS_METHODS.forkPreviewSubscribeLocalListeners,
  {
    payload: Schema.Struct({}),
    success: ForkLocalListenerList,
    error: EnvironmentAuthorizationError,
    stream: true,
  },
);

const WsVcsPrepareDraftWorktreeRpc = Rpc.make(FORK_WS_METHODS.vcsPrepareDraftWorktree, {
  payload: ForkPrepareDraftWorktreeInput,
  success: ForkPrepareDraftWorktreeResult,
  error: Schema.Union([OrchestrationV2ThreadLaunchError, EnvironmentAuthorizationError]),
});

const WsTerminalMoveToThreadRpc = Rpc.make(FORK_WS_METHODS.terminalMoveToThread, {
  payload: ForkMoveTerminalToThreadInput,
  success: Schema.Struct({}),
  error: Schema.Union([ForkMoveTerminalToThreadError, EnvironmentAuthorizationError]),
});

/** Fork: the answer holds only for this moment. The server prints the notice in held terminals. */
const WsForkUpdatesMayInstallRpc = Rpc.make(FORK_WS_METHODS.forkUpdatesMayInstall, {
  payload: ForkUpdateMayInstallInput,
  success: Schema.Boolean,
  error: EnvironmentAuthorizationError,
});

const WsThreadRecreateWorktreeRpc = Rpc.make(FORK_WS_METHODS.threadRecreateWorktree, {
  payload: ForkRecreateThreadWorktreeInput,
  success: WorktreeMcpHandoffResult,
  error: Schema.Union([WorktreeMcpFailure, EnvironmentAuthorizationError]),
});

const browserExtensionError = Schema.Union([BrowserExtensionError, EnvironmentAuthorizationError]);
const WsExtensionListAttachedRpc = Rpc.make(FORK_WS_METHODS.extensionListAttached, {
  payload: Schema.Struct({}),
  success: Schema.Array(BrowserExtensionClientRecord),
  error: browserExtensionError,
});
const WsExtensionUpdateSettingsRpc = Rpc.make(FORK_WS_METHODS.extensionUpdateSettings, {
  payload: BrowserExtensionUpdateSettingsRpcInput,
  success: BrowserExtensionClientRecord,
  error: browserExtensionError,
});
const WsExtensionSubscribeAttachedRpc = Rpc.make(FORK_WS_METHODS.extensionSubscribeAttached, {
  payload: Schema.Struct({}),
  success: Schema.Array(BrowserExtensionClientRecord),
  error: browserExtensionError,
  stream: true,
});

const WsStorageRetentionPreviewRpc = Rpc.make(FORK_WS_METHODS.storageRetentionPreview, {
  payload: StorageRetentionPreviewInput,
  success: StorageRetentionPreview,
  error: Schema.Union([StorageRetentionError, EnvironmentAuthorizationError]),
});
const WsStorageRetentionRunRpc = Rpc.make(FORK_WS_METHODS.storageRetentionRun, {
  payload: StorageRetentionRunInput,
  success: StorageCleanupReport,
  error: Schema.Union([StorageRetentionError, EnvironmentAuthorizationError]),
});

const accountsError = Schema.Union([AccountError, EnvironmentAuthorizationError]);
const WsAccountsSharingRpc = Rpc.make(FORK_WS_METHODS.accountsSharing, {
  payload: Schema.Struct({}),
  success: Schema.Array(AccountSharing),
  error: accountsError,
});
/** Fork: looks only. It can ask Claude Code who a folder is signed in as. */
const WsAccountsInspectRpc = Rpc.make(FORK_WS_METHODS.accountsInspect, {
  payload: AddAccountInput,
  success: AccountPlan,
  error: accountsError,
});
const WsAccountsAddRpc = Rpc.make(FORK_WS_METHODS.accountsAdd, {
  payload: AddAccountInput,
  success: AccountAdded,
  error: accountsError,
});
/** Fork: makes the links that an account of a group lacks, and creates its instance again. */
const WsAccountsShareRpc = Rpc.make(FORK_WS_METHODS.accountsShare, {
  payload: AccountInput,
  success: Schema.Struct({}),
  error: accountsError,
});
const WsAccountsEditRpc = Rpc.make(FORK_WS_METHODS.accountsEdit, {
  payload: AccountEdit,
  success: Schema.Struct({}),
  error: accountsError,
});

export const ForkWsRpcGroup = RpcGroup.make(
  WsForkChangelogListReleasesRpc,
  WsForkChangelogReleaseChangesRpc,
  WsForkChangelogUpstreamPendingRpc,
  WsMachineMapSubscribeRpc,
  WsMachineMapShareSettingsRpc,
  WsMachineMapSaveForAllRpc,
  WsMachineMapReadableEnvironmentsRpc,
  WsSidebarTabsEditRpc,
  WsWebPushPublicKeyRpc,
  WsWebPushSubscribeRpc,
  WsWebPushTestRpc,
  WsNativePushRegisterRpc,
  WsNativePushUnregisterRpc,
  WsNativePushTestRpc,
  WsForkPreviewSubscribeLocalListenersRpc,
  WsVcsPrepareDraftWorktreeRpc,
  WsTerminalMoveToThreadRpc,
  WsForkUpdatesMayInstallRpc,
  WsThreadRecreateWorktreeRpc,
  WsExtensionListAttachedRpc,
  WsExtensionUpdateSettingsRpc,
  WsExtensionSubscribeAttachedRpc,
  WsStorageRetentionPreviewRpc,
  WsStorageRetentionRunRpc,
  WsAccountsSharingRpc,
  WsAccountsInspectRpc,
  WsAccountsAddRpc,
  WsAccountsShareRpc,
  WsAccountsEditRpc,
);

/** Accounts are provider instances and their groups are a setting, so a write needs both scopes. */
export const isAccountsWrite = (method: string): boolean =>
  method.startsWith("accounts.") && method !== FORK_WS_METHODS.accountsSharing;

/** The fork part of `CLIENT_GUARDED_RPC_SCOPES`. */
export const FORK_CLIENT_GUARDED_RPC_SCOPES = {
  // Fork: MM-411. Sets shared values of the map, like a settings change on every machine.
  [FORK_WS_METHODS.machineMapShareSettings]: AuthSettingsWriteScope,
  [FORK_WS_METHODS.machineMapSaveForAll]: AuthSettingsWriteScope,
  // Fork: a change of the setting `sidebarTabs`.
  [FORK_WS_METHODS.sidebarTabsEdit]: AuthSettingsWriteScope,
  // Fork: the local desktop app reports desktop command results and its waiting update.
  // Fork: creates a worktree, as `vcs.createWorktree` does, and runs the project setup script.
  [FORK_WS_METHODS.vcsPrepareDraftWorktree]: AuthSourceControlWriteScope,
  // Fork: takes over a running terminal, as `terminal.open` and `terminal.close` need.
  [FORK_WS_METHODS.terminalMoveToThread]: AuthTerminalOperateScope,
  // Fork: creates a worktree and a branch, as `vcs.createWorktree` does. The server also requires
  // orchestration operate, because it rebinds the thread and sends a message.
  [FORK_WS_METHODS.threadRecreateWorktree]: AuthSourceControlWriteScope,
  // Fork: updates preferences for an attached browser extension from T3 Settings.
  [FORK_WS_METHODS.extensionUpdateSettings]: AuthSettingsWriteScope,
  // Fork: rewrites stored tool output, as Delete now (`server.runStorageCleanup`) does.
  [FORK_WS_METHODS.storageRetentionRun]: AuthSettingsWriteScope,
  // Fork: as a change of provider instances. See `isAccountsWrite` for the second scope.
  [FORK_WS_METHODS.accountsInspect]: AuthProvidersManageScope,
  [FORK_WS_METHODS.accountsAdd]: AuthProvidersManageScope,
  [FORK_WS_METHODS.accountsShare]: AuthProvidersManageScope,
  [FORK_WS_METHODS.accountsEdit]: AuthProvidersManageScope,
} as const;

/** The fork RPCs that the server's `RPC_REQUIRED_SCOPES` adds to `CLIENT_GUARDED_RPC_SCOPES`. */
export const FORK_RPC_READ_SCOPES = {
  [FORK_WS_METHODS.forkChangelogListReleases]: AuthOrchestrationReadScope,
  [FORK_WS_METHODS.forkChangelogReleaseChanges]: AuthOrchestrationReadScope,
  [FORK_WS_METHODS.forkChangelogUpstreamPending]: AuthOrchestrationReadScope,
  // Fork: machine map state for this server's clients. Only the desktop gets the token.
  [FORK_WS_METHODS.machineMapSubscribe]: AuthOrchestrationReadScope,
  // Fork: MM-1907. Names the machines whose threads this server's agents can read.
  [FORK_WS_METHODS.machineMapReadableEnvironments]: AuthOrchestrationReadScope,
  // Fork: a subscription receives the thread titles of this server, which reading allows already.
  [FORK_WS_METHODS.webPushPublicKey]: AuthOrchestrationReadScope,
  [FORK_WS_METHODS.webPushSubscribe]: AuthOrchestrationReadScope,
  [FORK_WS_METHODS.webPushTest]: AuthOrchestrationReadScope,
  // Fork: the same reason as Web Push. A device id is random, so a client removes only its own.
  [FORK_WS_METHODS.nativePushRegister]: AuthOrchestrationReadScope,
  [FORK_WS_METHODS.nativePushUnregister]: AuthOrchestrationReadScope,
  [FORK_WS_METHODS.nativePushTest]: AuthOrchestrationReadScope,
  // Fork: the same data class as `subscribeDiscoveredLocalServers`.
  [FORK_WS_METHODS.forkPreviewSubscribeLocalListeners]: AuthOrchestrationReadScope,
  // Fork: prints the update notice in held terminals, as the desktop update reports need.
  [FORK_WS_METHODS.forkUpdatesMayInstall]: AuthEnvironmentMaintainScope,
  // Fork: lists attached browser extensions alongside authorized clients.
  [FORK_WS_METHODS.extensionListAttached]: AuthAccessReadScope,
  [FORK_WS_METHODS.extensionSubscribeAttached]: AuthAccessReadScope,
  // Fork: counts only, the same data class as the storage cleanup report.
  [FORK_WS_METHODS.storageRetentionPreview]: AuthOrchestrationReadScope,
  // Fork: names of accounts and which files they share, no content.
  [FORK_WS_METHODS.accountsSharing]: AuthOrchestrationReadScope,
} as const;
