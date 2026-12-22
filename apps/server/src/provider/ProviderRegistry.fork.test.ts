import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts";
import type { ProviderInstance } from "@t3tools/provider-core/server/driver";
import * as ProviderLatestVersions from "@t3tools/provider-core/server/ProviderLatestVersions";
import { makeManualOnlyProviderMaintenanceCapabilities } from "@t3tools/provider-core/server/maintenanceResolver";
import * as SecretResolver from "@t3tools/secret-provider-core/server/SecretResolver";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import { HttpClient } from "effect/http";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../config.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as ModelManifest from "./ModelManifest.ts";
import * as ProviderInstanceRegistry from "./ProviderInstanceRegistry.ts";
import * as ProviderInstanceRegistryMutator from "./ProviderInstanceRegistryMutator.ts";
import * as ProviderRegistry from "./ProviderRegistry.ts";

const layerUnusedMutator = Layer.effect(
  ProviderInstanceRegistryMutator.ProviderInstanceRegistryMutator,
  ProviderInstanceRegistry.makeProviderInstanceRegistry<never>({
    drivers: [],
    configMap: {},
  }).pipe(Effect.map(({ mutator }) => mutator)),
).pipe(Layer.provide(SecretResolver.layer({ drivers: [], secretProviders: Effect.succeed({}) })));

const driver = ProviderDriverKind.make("antigravity");
const instanceId = ProviderInstanceId.make("account-a");

/** A registry over one live instance whose label and icon the test changes in place. */
const makeHarness = Effect.gen(function* () {
  const presentation: {
    displayName: string;
    customIcon?: { readonly kind: "emoji"; readonly emoji: string };
  } = { displayName: "Account A" };
  const instance: ProviderInstance = {
    instanceId,
    driverKind: driver,
    continuationIdentity: { driverKind: driver, continuationKey: "antigravity:account-a" },
    get displayName() {
      return presentation.displayName;
    },
    enabled: true,
    snapshot: {
      resolveMaintenance: () =>
        Effect.succeed(
          makeManualOnlyProviderMaintenanceCapabilities({ provider: driver, packageName: null }),
        ),
      getSnapshot: Effect.sync(() => ({
        instanceId,
        driver,
        ...presentation,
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
  const instances = yield* Ref.make([instance]);
  const changes = yield* PubSub.unbounded<void>();
  const services = yield* Layer.build(
    ProviderRegistry.layer.pipe(
      Layer.provide(layerUnusedMutator),
      Layer.provide(
        Layer.mergeAll(
          ModelManifest.layerTest,
          ProviderLatestVersions.layer,
          ServerSettings.layerTest(),
        ).pipe(
          Layer.provideMerge(
            Layer.succeed(
              HttpClient.HttpClient,
              HttpClient.make(() => Effect.die("no network")),
            ),
          ),
        ),
      ),
      Layer.provideMerge(
        Layer.succeed(ProviderInstanceRegistry.ProviderInstanceRegistry, {
          getInstance: (id) =>
            Ref.get(instances).pipe(Effect.map((all) => all.find((i) => i.instanceId === id))),
          listInstances: Ref.get(instances),
          listUnavailable: Effect.succeed([]),
          streamChanges: Stream.fromPubSub(changes),
          subscribeChanges: PubSub.subscribe(changes),
        }),
      ),
      Layer.provideMerge(
        ServerConfig.layerTest(process.cwd(), { prefix: "t3-provider-registry-fork-" }),
      ),
      Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
    ),
  );
  const registry = yield* ProviderRegistry.ProviderRegistry.pipe(Effect.provide(services));
  return { registry, presentation, instance, instances, changes };
});

describe("ProviderRegistry.layer", () => {
  it.effect("publishes a new label for an instance the registry kept live", () =>
    Effect.gen(function* () {
      const { registry, presentation, changes } = yield* makeHarness;
      const relabelled = yield* registry.streamChanges.pipe(
        Stream.filter((providers) => providers[0]?.displayName === "Account B"),
        Stream.runHead,
        Effect.forkChild({ startImmediately: true }),
      );
      presentation.displayName = "Account B";
      yield* PubSub.publish(changes, undefined);
      assert.isTrue(Option.isSome(yield* Fiber.join(relabelled)));

      const iconChanged = yield* registry.streamChanges.pipe(
        Stream.filter((providers) => providers[0]?.customIcon !== undefined),
        Stream.runHead,
        Effect.forkChild({ startImmediately: true }),
      );
      presentation.customIcon = { kind: "emoji", emoji: "🧪" };
      yield* PubSub.publish(changes, undefined);
      assert.isTrue(Option.isSome(yield* Fiber.join(iconChanged)));
    }),
  );

  it.effect("reports a provider's mode limits, and none where it has no say", () =>
    Effect.gen(function* () {
      const h = yield* makeHarness;
      const limitsOf = (id: ProviderInstanceId) =>
        h.registry.runtimeModeLimits({ instanceId: id, scanCwd: "/workspace" });
      assert.deepEqual(yield* limitsOf(instanceId), []);
      assert.deepEqual(yield* limitsOf(ProviderInstanceId.make("removed")), []);
      yield* Ref.set(h.instances, [
        {
          ...h.instance,
          runtimeModeLimitsForCwd: (cwd) =>
            Effect.succeed(
              cwd === "/workspace" ? [{ mode: "auto", reason: "project-settings" }] : [],
            ),
        },
      ]);
      assert.deepEqual(yield* limitsOf(instanceId), [{ mode: "auto", reason: "project-settings" }]);
    }),
  );
});
