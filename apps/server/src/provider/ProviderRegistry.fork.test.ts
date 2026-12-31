import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as CodexInstallation from "./CodexInstallation.ts";
import * as CodexManagedTokenBroker from "./CodexManagedTokenBroker.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, it, assert } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as ModelManifest from "./ModelManifest.ts";
import * as ProviderLatestVersions from "@t3tools/provider-core/server/ProviderLatestVersions";
import * as ServerConfig from "../config.ts";
import * as ServerSettingsModule from "../serverSettings.ts";
import type { ProviderInstance } from "@t3tools/provider-core/server/driver";
import * as ProviderInstanceRegistry from "./ProviderInstanceRegistry.ts";
import * as ProviderInstanceRegistryMutator from "./ProviderInstanceRegistryMutator.ts";
import * as ProviderRegistry from "./ProviderRegistry.ts";
import { makeManualOnlyProviderMaintenanceCapabilities } from "@t3tools/provider-core/server/maintenanceResolver";
import * as SecretResolver from "@t3tools/secret-provider-core/server/SecretResolver";

process.env.T3CODE_CURSOR_ENABLED = "1";

const layerUnusedMutator = Layer.effect(
  ProviderInstanceRegistryMutator.ProviderInstanceRegistryMutator,
  ProviderInstanceRegistry.makeProviderInstanceRegistry<never>({
    drivers: [],
    configMap: {},
  }).pipe(Effect.map(({ mutator }) => mutator)),
).pipe(Layer.provide(SecretResolver.layer({ drivers: [], secretProviders: Effect.succeed({}) })));

const layerTestHttpClient = Layer.succeed(
  HttpClient.HttpClient,
  HttpClient.make((request) =>
    Effect.succeed(HttpClientResponse.fromWeb(request, Response.json({ version: "0.0.0" }))),
  ),
).pipe(Layer.provideMerge(ModelManifest.layerTest));

const layerDefaultCodexAndSecrets = Layer.mergeAll(
  ServerSecretStore.layer,
  CodexInstallation.CodexInstallation.layer.pipe(
    Layer.provide(Layer.succeed(HostProcess.Environment, {})),
    Layer.provide(ServerSettingsModule.layerTest()),
  ),
).pipe(
  Layer.provide(
    Layer.mergeAll(
      ServerConfig.layerTest(process.cwd(), { prefix: "t3-provider-registry-defaults-" }).pipe(
        Layer.provide(NodeServices.layer),
      ),
      layerTestHttpClient,
      NodeServices.layer,
      NodeCrypto.layer,
    ),
  ),
);

const layerTestNodeServices = Layer.mergeAll(
  ProviderLatestVersions.layer,
  NodeServices.layer,
  NodeCrypto.layer,
  Layer.succeed(
    CodexManagedTokenBroker.CodexManagedTokenBroker,
    CodexManagedTokenBroker.CodexManagedTokenBroker.of({
      endpoint: Effect.succeed("unused-private-pipe"),
      awaitIdle: Effect.void,
    }),
  ),
  layerDefaultCodexAndSecrets,
  Layer.succeed(ServerEnvironment.ServerEnvironmentIdentity, {
    getEnvironmentId: Effect.succeed(EnvironmentId.make("00000000-0000-4000-8000-000000000001")),
  }),
  // A login shell that prints nothing, so refreshes never take PATH from the developer's profile.
  Layer.effect(
    HostProcess.Environment,
    Effect.sync(() => ({ ...process.env, SHELL: "/usr/bin/true" })),
  ),
  // An empty home, so the developer's own Claude settings never reach provider probes.
  Layer.effect(
    HostProcess.HomeDirectory,
    Effect.gen(function* () {
      return yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped();
    }),
  ).pipe(Layer.provide(NodeServices.layer)),
);

it.layer(
  Layer.mergeAll(layerTestNodeServices, ServerSettingsModule.layerTest(), layerTestHttpClient),
)("ProviderRegistry", (it) => {
  describe("ProviderRegistry.layer", () => {
    it.effect("publishes a new label for an instance the registry kept live", () =>
      Effect.gen(function* () {
        const driver = ProviderDriverKind.make("antigravity");
        const instanceId = ProviderInstanceId.make("account-a");
        let displayName = "Account A";
        let customIcon: { kind: "emoji"; emoji: string } | undefined;
        const instance: ProviderInstance = {
          instanceId,
          driverKind: driver,
          continuationIdentity: { driverKind: driver, continuationKey: "antigravity:account-a" },
          get displayName() {
            return displayName;
          },
          enabled: true,
          snapshot: {
            resolveMaintenance: () =>
              Effect.succeed(
                makeManualOnlyProviderMaintenanceCapabilities({
                  provider: driver,
                  packageName: null,
                }),
              ),
            getSnapshot: Effect.sync(() => ({
              instanceId,
              driver,
              displayName,
              ...(customIcon ? { customIcon } : {}),
              status: "ready" as const,
              enabled: true,
              installed: true,
              auth: { status: "authenticated" as const },
              checkedAt: "1970-01-01T00:00:00.000Z",
              version: "1.0.0",
              models: [],
              slashCommands: [],
              skills: [],
            })),
            refresh: Effect.die("unused"),
            streamChanges: Stream.empty,
            applyUsageLimits: () => Effect.void,
          },
          orchestrationAdapter: {} as ProviderInstance["orchestrationAdapter"],
          textGeneration: {} as ProviderInstance["textGeneration"],
        };
        const changes = yield* PubSub.unbounded<void>();
        const scope = yield* Scope.make();
        yield* Effect.addFinalizer(() => Scope.close(scope, Exit.void));
        const services = yield* Layer.build(
          ProviderRegistry.layer.pipe(
            Layer.provide(layerUnusedMutator),
            Layer.provideMerge(
              Layer.succeed(ProviderInstanceRegistry.ProviderInstanceRegistry, {
                getInstance: () => Effect.succeed(instance),
                listInstances: Effect.succeed([instance]),
                listUnavailable: Effect.succeed([]),
                streamChanges: Stream.fromPubSub(changes),
                subscribeChanges: PubSub.subscribe(changes),
              }),
            ),
            Layer.provideMerge(
              ServerConfig.layerTest(process.cwd(), { prefix: "t3-provider-registry-label-" }),
            ),
            Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
          ),
        ).pipe(Scope.provide(scope));
        const registry = yield* ProviderRegistry.ProviderRegistry.pipe(Effect.provide(services));
        const relabelled = yield* registry.streamChanges.pipe(
          Stream.filter((providers) => providers[0]?.displayName === "Account B"),
          Stream.runHead,
          Effect.forkChild({ startImmediately: true }),
        );
        displayName = "Account B";
        yield* PubSub.publish(changes, undefined);
        assert.isTrue(Option.isSome(yield* Fiber.join(relabelled)));

        const iconChanged = yield* registry.streamChanges.pipe(
          Stream.filter((providers) => providers[0]?.customIcon !== undefined),
          Stream.runHead,
          Effect.forkChild({ startImmediately: true }),
        );
        customIcon = { kind: "emoji", emoji: "🧪" };
        yield* PubSub.publish(changes, undefined);
        assert.isTrue(Option.isSome(yield* Fiber.join(iconChanged)));
      }),
    );
  });
});
