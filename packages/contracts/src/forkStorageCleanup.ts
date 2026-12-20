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

/** Fork: what the tool output retention of one storage cleanup run changed. */
export const ForkStorageCleanupReportFields = {
  toolOutputs: Schema.optionalKey(
    Schema.Struct({
      truncated: Schema.Number,
      cleared: Schema.Number,
      /** Bytes the rewritten rows no longer hold; the database file shrinks after compaction. */
      bytesRemoved: Schema.Number,
      failure: Schema.optionalKey(Schema.String),
    }),
  ),
};
