import type { ServerSettings } from "@t3tools/contracts/settings";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import type * as Layer from "effect/Layer";
import type * as Scope from "effect/Scope";
import type * as SqlClient from "effect/sql/SqlClient";

import type * as Orchestrator from "../../src/orchestration-v2/Orchestrator.ts";
import type * as ProjectionStore from "../../src/orchestration-v2/ProjectionStore.ts";
import type * as ThreadCommandExecutor from "../../src/orchestration-v2/ThreadCommandExecutor.ts";
import type * as ThreadManagementService from "../../src/orchestration-v2/ThreadManagementService.ts";
import type * as ProviderRegistry from "../../src/provider/ProviderRegistry.ts";
import * as ServerSettingsService from "../../src/serverSettings.ts";

/** Fork: services and workers that one story adds to the server it runs against. */
export interface StoryExtension {
  readonly settings?: Partial<ServerSettings>;
  /** Services that the server reads when they are present. */
  readonly services?: Layer.Layer<ProviderRegistry.ProviderRegistry>;
  /** Runs once the server is up, before the first step. */
  readonly start?: (
    runtime: Context.Context<
      | Orchestrator.OrchestratorV2
      | ProjectionStore.ProjectionStoreV2
      | ServerSettingsService.ServerSettingsService
      | SqlClient.SqlClient
      | ThreadCommandExecutor.ThreadCommandExecutor
      | ThreadManagementService.ThreadManagementService
    >,
  ) => Effect.Effect<void, never, Scope.Scope>;
}

type ExtensionContext = Parameters<NonNullable<StoryExtension["start"]>>[0];

/** Starts an extension with the settings service that the replay layer keeps to itself. */
export function makeExtensionHost(extension: StoryExtension | undefined) {
  let settings: ServerSettingsService.ServerSettingsService["Service"] | undefined;
  return {
    onServerSettings: (service: ServerSettingsService.ServerSettingsService["Service"]) => {
      settings = service;
    },
    start: (
      runtime: Context.Context<
        Exclude<
          ExtensionContext extends Context.Context<infer Services> ? Services : never,
          ServerSettingsService.ServerSettingsService
        >
      >,
    ) =>
      extension?.start === undefined || settings === undefined
        ? Effect.void
        : extension.start(
            Context.add(runtime, ServerSettingsService.ServerSettingsService, settings),
          ),
  };
}
