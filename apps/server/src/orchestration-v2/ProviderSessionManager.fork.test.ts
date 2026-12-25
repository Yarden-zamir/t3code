import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { EnvironmentId, ProviderSessionId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import { AgentScope } from "@t3tools/shared/AgentScope";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as HttpServer from "effect/http/HttpServer";
import * as NetAddress from "effect/net/NetAddress";

import { makePersistenceLayers } from "../../testkit/PersistenceLayers.ts";
import { layerRealGit } from "../../testkit/ProviderTurnStartFixtures.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as McpGateway from "../mcp/McpGateway.ts";
import * as McpSessionRegistry from "../mcp/McpSessionRegistry.ts";
import * as ProviderInstallationGate from "../provider/ProviderInstallationGate.ts";
import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import { CodexProviderCapabilities } from "./Adapters/CodexAdapterSupport.ts";
import * as CommandOutputHub from "./CommandOutputHub.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ProviderEventIngestor from "./ProviderEventIngestor.ts";
import * as AgentPullRequestEnds from "./AgentPullRequestEnds.ts";
import * as ProviderSessionManager from "./ProviderSessionManager.ts";
import * as ThreadCommandExecutor from "./ThreadCommandExecutor.ts";
import * as ThreadViewers from "./ThreadViewers.ts";

const instanceId = ProviderInstanceId.make("codex");
const threadId = ThreadId.make("thread-1");

const layerRegistry = Layer.effect(
  McpSessionRegistry.McpSessionRegistry,
  McpSessionRegistry.__testing.make(),
).pipe(
  Layer.provide(
    Layer.succeed(
      HttpServer.HttpServer,
      HttpServer.HttpServer.of({
        address: NetAddress.inetAddressFromIpStringUnsafe("127.0.0.1", 43123),
        serve: (() => Effect.void) as HttpServer.HttpServer["Service"]["serve"],
      }),
    ),
  ),
  Layer.provide(
    Layer.succeed(
      ServerEnvironment.ServerEnvironment,
      ServerEnvironment.ServerEnvironment.of({
        getEnvironmentId: Effect.succeed(EnvironmentId.make("environment-1")),
        getDescriptor: Effect.die("unused"),
      }),
    ),
  ),
);

const { layerAll: layerPersistence } = makePersistenceLayers();
const layerIngestor = ProviderEventIngestor.layer.pipe(
  Layer.provide(
    Layer.mergeAll(
      ProviderInstanceRegistry.layerEmpty,
      layerPersistence,
      ThreadCommandExecutor.layer,
    ).pipe(Layer.provideMerge(layerRealGit)),
  ),
);

it.effect.each(["gateway routing", "agent scope cleanup"] as const)(
  "a start interrupted during %s leaves no live credential",
  (step) =>
    Effect.gen(function* () {
      const reached = yield* Deferred.make<void>();
      const hang = Deferred.succeed(reached, undefined).pipe(Effect.andThen(Effect.never));
      const tokens: Array<string> = [];
      const layerRecording = Layer.effect(
        McpSessionRegistry.McpSessionRegistry,
        Effect.map(McpSessionRegistry.McpSessionRegistry, (registry) =>
          McpSessionRegistry.McpSessionRegistry.of({
            ...registry,
            issue: (request) =>
              registry
                .issue(request)
                .pipe(
                  Effect.tap(({ config }) =>
                    Effect.sync(() => tokens.push(config.authorizationHeader.slice(7))),
                  ),
                ),
          }),
        ),
      ).pipe(Layer.provide(layerRegistry));

      yield* Effect.gen(function* () {
        const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
        const registry = yield* McpSessionRegistry.McpSessionRegistry;
        const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
        const opening = yield* manager
          .open({
            threadId,
            providerSessionId: ProviderSessionId.make("provider-session-1"),
            modelSelection: { instanceId, model: "gpt-5" },
            runtimePolicy: {
              runtimeMode: "full-access",
              interactionMode: "default",
              cwd: null,
            },
          })
          .pipe(Effect.scoped, Effect.forkChild);
        yield* Deferred.await(reached);
        yield* Fiber.interrupt(opening);
        for (const token of tokens) expect(yield* registry.resolve(token)).toBeUndefined();
        expect(yield* mcpSessions.read(threadId)).toBeUndefined();
        expect(tokens).toHaveLength(step === "gateway routing" ? 1 : 0);
      }).pipe(
        Effect.provide(
          ProviderSessionManager.layerWithOptions({}).pipe(
            Layer.provideMerge(Layer.merge(layerRecording, McpProviderSessions.layer)),
            Layer.provide(
              Layer.mergeAll(
                ProviderAdapterRegistry.layerSingle(
                  ProviderAdapter.ProviderAdapter.of({
                    instanceId,
                    driver: ProviderDriverKind.make("codex"),
                    getCapabilities: () => Effect.succeed(CodexProviderCapabilities),
                    planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
                    openSession: () => Effect.never,
                  }),
                ),
                Layer.succeed(
                  McpGateway.McpGateway,
                  McpGateway.McpGateway.of({
                    route: ({ tools }) =>
                      step === "gateway routing" ? hang : Effect.succeed(tools),
                    stdio: () => Effect.undefined,
                    signInTarget: () => Effect.undefined,
                    upstream: () => Effect.undefined,
                    signInRequired: () => Effect.succeed(false),
                    routes: () => Effect.succeed(false),
                    forgetThread: () => Effect.void,
                    revokeCredential: () => Effect.void,
                    policyChanged: () => Effect.void,
                    serverChanged: () => Effect.void,
                    threadsOffering: () => Effect.succeed([]),
                  }),
                ),
                Layer.effect(
                  AgentScope,
                  Effect.map(AgentScope, (scope) => ({
                    ...scope,
                    clear: () => (step === "agent scope cleanup" ? hang : Effect.void),
                  })),
                ),
                layerPersistence,
                layerIngestor,
                CommandOutputHub.layer.pipe(Layer.provide(layerPersistence)),
                ProviderInstallationGate.layer,
                ThreadCommandExecutor.layer,
                ThreadViewers.layer,
                AgentPullRequestEnds.layer,
              ),
            ),
            Layer.provide(Layer.merge(NodeServices.layer, NodeCrypto.layer)),
          ),
        ),
      );
    }),
);
