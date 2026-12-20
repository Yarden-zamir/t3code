import type { EnvironmentId, ServerSettings, StorageCleanupReport } from "@t3tools/contracts";

import { msg } from "gt-react";

import { formatBytes } from "../../lib/formatBytes";
import type { MessageResolver } from "../../i18n/messages";

type ToolOutputRetentionKey = "toolOutputTruncateAfterDays" | "toolOutputClearAfterDays";

type CapabilityEnvironment = {
  readonly environmentId: EnvironmentId;
  readonly connection: { readonly phase: string };
  readonly serverConfig: {
    readonly environment: { readonly capabilities: { readonly toolOutputRetention?: boolean } };
  } | null;
};

const supports = (environment: CapabilityEnvironment) =>
  environment.connection.phase === "connected" &&
  environment.serverConfig?.environment.capabilities.toolOutputRetention === true;

/** Fork: search lists the tool output rows when any connected server supports them. */
export function hasToolOutputRetentionEnvironment(
  environments: ReadonlyArray<CapabilityEnvironment>,
): boolean {
  return environments.some(supports);
}

/** Fork: a search target on those rows asks for a supporting machine when the selection has none. */
export function toolOutputRetentionSearchAvailability(
  environments: ReadonlyArray<CapabilityEnvironment>,
  connectedEnvironments: Parameters<typeof supportsToolOutputRetention>[0],
) {
  return {
    eligibleEnvironmentIds: environments
      .filter(supports)
      .map((environment) => environment.environmentId),
    isTargetAvailable: supportsToolOutputRetention(connectedEnvironments),
  };
}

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
  resolve: MessageResolver,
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
