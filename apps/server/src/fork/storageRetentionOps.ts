/**
 * Fork: the history retention calls that Settings (`storageRetention.*` RPCs) and agents
 * (`t3.storage_retention_*` kitshn ops) share, so both run the same StorageCleanup code and the
 * same managed-policy checks.
 */
import type { ServerSettings } from "@t3tools/contracts/settings";
import {
  type StorageRetentionBlock,
  StorageRetentionError,
  type StorageRetentionMode,
} from "@t3tools/contracts/forkStorageCleanup";
import * as Effect from "effect/Effect";

import type * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import type * as StorageCleanup from "../storageCleanup.ts";

type Cleanup = StorageCleanup.StorageCleanup["Service"];
type Policy = ManagedPolicy.ManagedPolicy["Service"] | undefined;

/**
 * Why `mode` is refused, or undefined. A policy that locks `toolOutputClearAfterDays` off keeps
 * tool output, so Clear all is refused too; an unlocked age that the owner turned off is no
 * refusal, since Clear all is the owner's own choice.
 */
const storageRetentionBlock = (
  policy: Policy,
  mode: StorageRetentionMode,
): StorageRetentionBlock | undefined => {
  const clear = policy?.document?.settings?.["toolOutputClearAfterDays"];
  if (mode !== "clear-all" || clear?.locked !== true || clear.value !== null) return undefined;
  const organization = policy?.document?.organization;
  return {
    kind: "policy-keeps-tool-output",
    ...(organization === undefined ? {} : { organization }),
  };
};

/** The refusal in English, for agents and the CLI; Settings words `blocked` itself. */
const blockedReasonText = (block: StorageRetentionBlock) =>
  `${block.organization ?? "A managed policy"} keeps tool output: clearing it is turned off.`;

/** The dry run of `mode`, with the policy refusal that a run would meet. */
export const previewStorageRetention = (
  cleanup: Cleanup,
  policy: Policy,
  mode: StorageRetentionMode,
) =>
  cleanup.previewToolOutputRetention(mode).pipe(
    Effect.map((preview) => {
      const blocked = storageRetentionBlock(policy, mode);
      return blocked === undefined
        ? preview
        : { ...preview, blockedReason: blockedReasonText(blocked), blocked };
    }),
  );

/** Runs `mode`: `configured` is Delete now, `clear-all` is Clear all past tool outputs. */
export const runStorageRetention = (
  cleanup: Cleanup,
  policy: Policy,
  mode: StorageRetentionMode,
) => {
  const blocked = storageRetentionBlock(policy, mode);
  if (blocked !== undefined) {
    return Effect.fail(new StorageRetentionError({ reason: blockedReasonText(blocked), blocked }));
  }
  return mode === "clear-all"
    ? cleanup.clearAllToolOutputs
    : cleanup.runNow.pipe(
        Effect.mapError((error) => new StorageRetentionError({ reason: error.message })),
      );
};

const RETENTION_KEYS = [
  "toolOutputTruncateAfterDays",
  "toolOutputClearAfterDays",
  "usageHistoryRetentionDays",
  "storageCleanup",
  "worktreeCleanup",
  "worktreeArtifactsAfterDays",
] as const satisfies ReadonlyArray<keyof ServerSettings>;

/** The retention settings in effect, the policy locks on them, the last run and a dry run. */
export const storageRetentionStatus = Effect.fn("StorageRetentionOps.status")(function* (
  cleanup: Cleanup,
  settings: ServerSettings,
  policy: Policy,
  mode: StorageRetentionMode,
) {
  const locked = policy?.summary?.lockedSettings ?? [];
  return {
    settings: Object.fromEntries(RETENTION_KEYS.map((key) => [key, settings[key]])),
    lockedSettings: locked.filter((path) =>
      RETENTION_KEYS.some((key) => path === key || path.startsWith(`${key}.`)),
    ),
    lastRun: yield* cleanup.latestReport,
    preview: yield* previewStorageRetention(cleanup, policy, mode),
  };
});

/** Fork: why a kitshn `t3.set_setting` of server `key` is refused by the policy, or null. */
export const lockedSettingProblem = (policy: Policy, key: string): string | null =>
  (policy?.summary?.lockedSettings ?? []).some((path) => path === key || path.startsWith(`${key}.`))
    ? `${key} is locked by ${policy?.document?.organization ?? "a managed policy"}.`
    : null;
