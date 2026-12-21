/**
 * Fork: the history retention calls that Settings (`storageRetention.*` RPCs) and agents
 * (`t3.storage_retention_*` kitshn ops) share, so both run the same StorageCleanup code.
 */
import {
  type ServerSettings,
  StorageRetentionError,
  type StorageRetentionMode,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import type * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import type * as StorageCleanup from "../storageCleanup.ts";

type Cleanup = StorageCleanup.StorageCleanup["Service"];

/** Runs `mode`: `configured` is Delete now, `clear-all` is Clear all past tool outputs. */
export const runStorageRetention = (cleanup: Cleanup, mode: StorageRetentionMode) =>
  mode === "clear-all"
    ? cleanup.clearAllToolOutputs
    : cleanup.runNow.pipe(
        Effect.mapError((error) => new StorageRetentionError({ reason: error.message })),
      );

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
  policy: ManagedPolicy.ManagedPolicy["Service"] | undefined,
  mode: StorageRetentionMode,
) {
  const locked = policy?.summary?.lockedSettings ?? [];
  return {
    settings: Object.fromEntries(RETENTION_KEYS.map((key) => [key, settings[key]])),
    lockedSettings: locked.filter((path) =>
      RETENTION_KEYS.some((key) => path === key || path.startsWith(`${key}.`)),
    ),
    lastRun: yield* cleanup.latestReport,
    preview: yield* cleanup.previewToolOutputRetention(mode),
  };
});
