import * as Schema from "effect/Schema";

export const FORK_ARTIFACT_FOLDER_TYPES = [
  "android-build",
  "gradle-cache",
  "build-output",
  "cache",
  "node_modules",
] as const;
const FolderType = Schema.Literals(FORK_ARTIFACT_FOLDER_TYPES);
export type ForkArtifactFolderType = typeof FolderType.Type;

const ArtifactBreakdown = Schema.Array(
  Schema.Struct({
    folderType: FolderType,
    logicalBytes: Schema.Number,
    folders: Schema.Number,
  }),
);
export type ForkArtifactBreakdown = typeof ArtifactBreakdown.Type;

export const ForkStorageCleanupReportEntryFields = {
  artifactBreakdown: Schema.optionalKey(ArtifactBreakdown),
};

/**
 * Fork: `configured` applies the retention ages; `clear-all` clears every past tool output of a
 * finished turn, whatever the ages.
 */
export const StorageRetentionMode = Schema.Literals(["configured", "clear-all"]);
export type StorageRetentionMode = typeof StorageRetentionMode.Type;

/** Fork: what the tool output retention of one storage cleanup run changed. */
export const ForkStorageCleanupReportFields = {
  toolOutputs: Schema.optionalKey(
    Schema.Struct({
      /** Absent on servers from before Clear all past tool outputs: the configured ages. */
      mode: Schema.optionalKey(StorageRetentionMode),
      truncated: Schema.Number,
      cleared: Schema.Number,
      /** Bytes the rewritten rows no longer hold; the database file shrinks after compaction. */
      bytesRemoved: Schema.Number,
      failure: Schema.optionalKey(Schema.String),
    }),
  ),
};

/** Fork: the cleanup that a configured run (Delete now) does besides tool output. */
export const StorageCleanupScope = Schema.Literals([
  "worktrees",
  "worktree-artifacts",
  "worktree-branches",
  "browser-artifacts",
  "rotated-logs",
]);
export type StorageCleanupScope = typeof StorageCleanupScope.Type;

/** Fork: why a storage retention run is refused, for clients to word in their own language. */
export const StorageRetentionBlock = Schema.Struct({
  kind: Schema.Literal("policy-keeps-tool-output"),
  /** The organization that the managed policy names, if any. */
  organization: Schema.optionalKey(Schema.String),
});
export type StorageRetentionBlock = typeof StorageRetentionBlock.Type;

/** Fork: a dry run of one storage retention mode, by the rules the run uses. */
export const StorageRetentionPreview = Schema.Struct({
  mode: StorageRetentionMode,
  /** Tool outputs that the run would shorten or clear; outputs of 200 characters or less stay. */
  outputs: Schema.Number,
  /** About the bytes those outputs would no longer hold. */
  estimatedBytes: Schema.Number,
  /** Finished turns those outputs belong to. */
  finishedRuns: Schema.Number,
  /** Turns still running, which keep every output. */
  activeRuns: Schema.Number,
  /** Cleanup the run also does: `configured` is all of Delete now. */
  alsoRuns: Schema.Array(StorageCleanupScope),
  /** Why the run is refused here, in English, such as a managed policy that keeps tool output. */
  blockedReason: Schema.optionalKey(Schema.String),
  /** The same refusal as data. */
  blocked: Schema.optionalKey(StorageRetentionBlock),
});
export type StorageRetentionPreview = typeof StorageRetentionPreview.Type;

export const StorageRetentionPreviewInput = Schema.Struct({ mode: StorageRetentionMode });
export type StorageRetentionPreviewInput = typeof StorageRetentionPreviewInput.Type;

/** `confirm` must be true: a run cannot be the default of a call. */
export const StorageRetentionRunInput = Schema.Struct({
  mode: StorageRetentionMode,
  confirm: Schema.Literal(true),
});
export type StorageRetentionRunInput = typeof StorageRetentionRunInput.Type;

export class StorageRetentionError extends Schema.TaggedError<StorageRetentionError>()(
  "StorageRetentionError",
  { reason: Schema.String, blocked: Schema.optionalKey(StorageRetentionBlock) },
) {
  override get message(): string {
    return this.reason;
  }
}
