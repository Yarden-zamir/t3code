import { FORK_WS_METHODS } from "@t3tools/contracts/forkRpc";

/** Fork: the aggregate of each fork RPC in the server metrics. */
export const FORK_RPC_AGGREGATES = {
  [FORK_WS_METHODS.forkChangelogListReleases]: "forkChangelog",
  [FORK_WS_METHODS.forkChangelogReleaseChanges]: "forkChangelog",
  [FORK_WS_METHODS.forkChangelogUpstreamPending]: "forkChangelog",
  [FORK_WS_METHODS.machineMapSubscribe]: "machineMap",
  [FORK_WS_METHODS.machineMapShareSettings]: "machineMap",
  [FORK_WS_METHODS.machineMapSaveForAll]: "machineMap",
  [FORK_WS_METHODS.machineMapReadableEnvironments]: "machineMap",
  [FORK_WS_METHODS.sidebarTabsEdit]: "server",
  [FORK_WS_METHODS.webPushPublicKey]: "webPush",
  [FORK_WS_METHODS.webPushSubscribe]: "webPush",
  [FORK_WS_METHODS.webPushTest]: "webPush",
  [FORK_WS_METHODS.nativePushRegister]: "nativePush",
  [FORK_WS_METHODS.nativePushUnregister]: "nativePush",
  [FORK_WS_METHODS.nativePushTest]: "nativePush",
  [FORK_WS_METHODS.forkPreviewSubscribeLocalListeners]: "preview",
  [FORK_WS_METHODS.vcsPrepareDraftWorktree]: "vcs",
  [FORK_WS_METHODS.terminalMoveToThread]: "terminal",
  [FORK_WS_METHODS.forkUpdatesMayInstall]: "forkUpdates",
  [FORK_WS_METHODS.threadRecreateWorktree]: "vcs",
  [FORK_WS_METHODS.extensionListAttached]: "extension",
  [FORK_WS_METHODS.extensionUpdateSettings]: "extension",
  [FORK_WS_METHODS.extensionSubscribeAttached]: "extension",
  [FORK_WS_METHODS.storageRetentionPreview]: "server",
  [FORK_WS_METHODS.storageRetentionRun]: "server",
  [FORK_WS_METHODS.accountsSharing]: "accounts",
  [FORK_WS_METHODS.accountsInspect]: "accounts",
  [FORK_WS_METHODS.accountsAdd]: "accounts",
  [FORK_WS_METHODS.accountsShare]: "accounts",
  [FORK_WS_METHODS.accountsEdit]: "accounts",
} as const satisfies Readonly<
  Record<(typeof FORK_WS_METHODS)[keyof typeof FORK_WS_METHODS], string>
>;
