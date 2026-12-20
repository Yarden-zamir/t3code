import type { ServerSettings, StorageCleanupReport } from "@t3tools/contracts";

import { mSource, msg } from "gt-react";

import { formatBytes } from "../../lib/formatBytes";
import type { MessageResolver } from "../../i18n/messages";

export type ToolOutputRetentionKey = "toolOutputTruncateAfterDays" | "toolOutputClearAfterDays";

/** Fork: upstream servers ignore the tool output ages, so their rows stay hidden. */
export function supportsToolOutputRetention(
  environments: ReadonlyArray<{
    readonly serverConfig: {
      readonly environment: {
        readonly capabilities: { readonly toolOutputRetention?: boolean };
      };
    } | null;
  }>,
): boolean {
  return (
    environments.length > 0 &&
    environments.every(
      (environment) =>
        environment.serverConfig?.environment.capabilities.toolOutputRetention === true,
    )
  );
}

/** Fork: whether Delete now has tool output to prune on this machine. */
export function hasToolOutputRetentionRules(
  environment: {
    readonly serverConfig: {
      readonly environment: {
        readonly capabilities: { readonly toolOutputRetention?: boolean };
      };
      readonly settings: Pick<ServerSettings, ToolOutputRetentionKey>;
    } | null;
  } | null,
): boolean {
  const config = environment?.serverConfig;
  return (
    config?.environment.capabilities.toolOutputRetention === true &&
    (config.settings.toolOutputTruncateAfterDays !== null ||
      config.settings.toolOutputClearAfterDays !== null)
  );
}

/** Fork: the tool output part of a cleanup run's summary, or an empty string. */
export function toolOutputRetentionSummary(
  report: StorageCleanupReport,
  resolve: MessageResolver = mSource,
): string {
  const result = report.toolOutputs;
  if (result === undefined) return "";
  if (result.failure !== undefined) {
    return ` ${resolve(msg`Tool output retention failed: ${{ failure: result.failure }}`)}`;
  }
  if (result.truncated === 0 && result.cleared === 0) return "";
  return ` ${resolve(
    msg`Tool output: ${{ truncated: result.truncated }} shortened, ${{ cleared: result.cleared }} cleared, ${{ size: formatBytes(Math.max(0, result.bytesRemoved)) }} removed from the database.`,
  )}`;
}
