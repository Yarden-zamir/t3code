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

/**
 * Fork: a dry run of one storage retention mode. Counts read only row headers, so they are upper
 * bounds: an output that a pass already shortened or cleared can still count.
 */
export const StorageRetentionPreview = Schema.Struct({
  mode: StorageRetentionMode,
  /** Tool outputs of finished turns in scope. */
  outputs: Schema.Number,
  /** Bytes those outputs hold beyond what a cleared output keeps. */
  estimatedBytes: Schema.Number,
  /** Finished turns in scope. */
  finishedRuns: Schema.Number,
  /** Turns still running, which keep every output. */
  activeRuns: Schema.Number,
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
  { reason: Schema.String },
) {
  override get message(): string {
    return this.reason;
  }
}
