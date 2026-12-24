import type { ForkArtifactFolderType } from "@t3tools/contracts/forkStorageCleanup";
import type { StorageCleanupReportEntry, StorageCleanupReport } from "@t3tools/contracts/settings";
import { useGT } from "gt-react";

import { formatBytes } from "../../lib/formatBytes";
import { SettingsRow } from "./settingsLayout";
import type { MessageResolver } from "../../i18n/messages";
import { toolOutputRetentionSummary } from "./forkHistoryRetention";

const labels: Record<ForkArtifactFolderType, string> = {
  "android-build": "Android builds",
  "gradle-cache": "Gradle caches",
  "build-output": "Other builds",
  cache: "Other caches",
  node_modules: "node_modules",
};

export function forkArtifactReclamationSummary(
  report: StorageCleanupReport,
  resolve: MessageResolver,
) {
  return artifactReclamationSummary(report) + toolOutputRetentionSummary(report, resolve);
}

function artifactReclamationSummary(report: StorageCleanupReport) {
  if (report.entries.some((entry) => entry.artifactBreakdown !== undefined))
    return report.bytesFreed > 0
      ? `Other cleanup reported ${formatBytes(report.bytesFreed)}; physical artifact reclamation was not measured.`
      : "Artifact sizes are logical; physical reclamation was not measured.";
  return `${formatBytes(report.bytesFreed)} recovered.`;
}

/** The sentence that follows a cleanup reason, which may or may not end with a period. */
export function forkArtifactBreakdownText(
  reason: string,
  breakdown: StorageCleanupReportEntry["artifactBreakdown"],
): string | null {
  if (!breakdown?.length) return null;
  const folders = breakdown
    .map(
      (entry) =>
        `${labels[entry.folderType]}: ${formatBytes(entry.logicalBytes)} (${entry.folders} ${entry.folders === 1 ? "folder" : "folders"})`,
    )
    .join("; ");
  return `${reason.trimEnd().endsWith(".") ? " " : ". "}Logical bytes removed: ${folders}. Shared filesystem blocks can make physical space reclaimed much smaller.`;
}

export function ForkWorktreeArtifactBreakdown({
  reason,
  breakdown,
}: {
  reason: string;
  breakdown: StorageCleanupReportEntry["artifactBreakdown"];
}) {
  const text = forkArtifactBreakdownText(reason, breakdown);
  return text === null ? null : <span>{text}</span>;
}

/** Fork: the tool output part of a cleanup run, as one row of the Last run receipt. */
export function ForkToolOutputReceipt({
  report,
  environmentLabel,
}: {
  report: StorageCleanupReport;
  environmentLabel: string;
}) {
  const gt = useGT();
  const result = report.toolOutputs;
  if (result === undefined) return null;
  const counts = gt`${{ shortened: result.truncated }} shortened, ${{ cleared: result.cleared }} cleared, ${{ size: formatBytes(Math.max(0, result.bytesRemoved)) }} removed from the database.`;
  return (
    <SettingsRow
      title={
        result.mode === "clear-all" ? gt`Clear all past tool outputs` : gt`Tool output retention`
      }
      description={
        <span className="block space-y-1 select-text">
          {result.failure === undefined ? (
            <span className="block">{counts}</span>
          ) : (
            <span className="block text-destructive">{result.failure}</span>
          )}
          <span className="block text-foreground/80">{environmentLabel}</span>
        </span>
      }
    />
  );
}
