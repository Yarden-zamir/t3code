/** Fork: what only a server of this fork can do. Absent on upstream and older servers. */
import * as Schema from "effect/Schema";

export const ForkCapabilities = Schema.Struct({
  /** Storage cleanup honors `toolOutputTruncateAfterDays` and `toolOutputClearAfterDays`. */
  toolOutputRetention: Schema.optionalKey(Schema.Boolean),
  /** Honors the `worktreePathTemplate` setting. */
  worktreePathTemplate: Schema.optionalKey(Schema.Boolean),
  /** Honors `idleCompaction` in per-project provider overrides; older servers drop it. */
  projectIdleCompactionOverrides: Schema.optionalKey(Schema.Boolean),
  /** Has the `nestedSideChatsEnabled` Labs setting. */
  nestedSideChats: Schema.optionalKey(Schema.Boolean),
  /** Checks the original machine and the delegated app against local kitshn grants. */
  kitshnMcpDelegation: Schema.optionalKey(Schema.Boolean),
  /** Honors the background network settings. A client decodes their defaults from any server. */
  backgroundNetworkControl: Schema.optionalKey(Schema.Boolean),
  /** Cloudflare Access pairing takes a PKCE `code_challenge`; older servers ignore it. */
  pairingExchangeChallenge: Schema.optionalKey(Schema.Boolean),
  /** Has `machineMap.saveForAll`. */
  saveForAll: Schema.optionalKey(Schema.Boolean),
  /** Has `sidebarTabs.edit`. */
  sidebarTabEdits: Schema.optionalKey(Schema.Boolean),
  /** Honors the `providerTypeIcons` setting; older servers drop it. */
  providerTypeIcons: Schema.optionalKey(Schema.Boolean),
  /** Honors `onlyIfIdle` of `thread.archive` and `thread.settle`; older servers drop it. */
  threadOnlyIfIdle: Schema.optionalKey(Schema.Boolean),
});
