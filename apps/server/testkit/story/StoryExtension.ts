import type { ServerSettings } from "@t3tools/contracts/settings";
import type * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
import type * as Layer from "effect/Layer";
import type * as Scope from "effect/Scope";
import type * as SqlClient from "effect/sql/SqlClient";

import type * as Orchestrator from "../../src/orchestration-v2/Orchestrator.ts";
import type * as ProjectionStore from "../../src/orchestration-v2/ProjectionStore.ts";
import type * as ThreadCommandExecutor from "../../src/orchestration-v2/ThreadCommandExecutor.ts";
import type * as ThreadManagementService from "../../src/orchestration-v2/ThreadManagementService.ts";
import type * as ProviderRegistry from "../../src/provider/ProviderRegistry.ts";
import type * as ServerSettingsService from "../../src/serverSettings.ts";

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
