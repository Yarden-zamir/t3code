import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import type { ProviderInstance } from "@t3tools/provider-core/server/driver";
import { makeManualOnlyProviderMaintenanceCapabilities } from "@t3tools/provider-core/server/maintenanceResolver";
import * as ProviderLatestVersions from "@t3tools/provider-core/server/ProviderLatestVersions";
import * as SecretResolver from "@t3tools/secret-provider-core/server/SecretResolver";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Stream from "effect/Stream";

import { instanceSnapshot } from "../../testkit/InstanceRolloverKit.ts";
import * as ServerConfig from "../config.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as ModelManifest from "./ModelManifest.ts";
import * as ProviderInstanceRegistry from "./ProviderInstanceRegistry.ts";
import * as ProviderInstanceRegistryMutator from "./ProviderInstanceRegistryMutator.ts";
import * as ProviderRegistry from "./ProviderRegistry.ts";

const driverKind = ProviderDriverKind.make("antigravity");
const instanceId = ProviderInstanceId.make("account-a");

it.effect("clients get the new name and icon of an account that stays live", () =>
  Effect.gen(function* () {
    const changes = yield* PubSub.unbounded<void>();
    const shown: Partial<ServerProvider> = { displayName: "Account A" };
    const instance = {
      instanceId,
      driverKind,
      continuationIdentity: { driverKind, continuationKey: "account-a" },
      enabled: true,
      snapshot: {
        resolveMaintenance: () =>
          Effect.succeed(
            makeManualOnlyProviderMaintenanceCapabilities({
              provider: driverKind,
              packageName: null,
            }),
          ),
        getSnapshot: Effect.sync(() =>
          instanceSnapshot(instanceId, { driver: driverKind, ...shown }),
        ),
        refresh: Effect.die("unused"),
        streamChanges: Stream.empty,
        applyUsageLimits: () => Effect.void,
      },
    } as unknown as ProviderInstance;
    const layer = ProviderRegistry.layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          Layer.effect(
            ProviderInstanceRegistryMutator.ProviderInstanceRegistryMutator,
            ProviderInstanceRegistry.makeProviderInstanceRegistry<never>({
              drivers: [],
              configMap: {},
            }).pipe(Effect.map(({ mutator }) => mutator)),
          ).pipe(
            Layer.provide(
              SecretResolver.layer({ drivers: [], secretProviders: Effect.succeed({}) }),
            ),
          ),
          ModelManifest.layerTest,
          ProviderLatestVersions.layer,
          Layer.succeed(ProviderInstanceRegistry.ProviderInstanceRegistry, {
            getInstance: () => Effect.succeed(instance),
            listInstances: Effect.succeed([instance]),
            listUnavailable: Effect.succeed([]),
            streamChanges: Stream.fromPubSub(changes),
            subscribeChanges: PubSub.subscribe(changes),
          }),
          ServerSettings.layerTest(),
          ServerConfig.layerTest(process.cwd(), { prefix: "t3-provider-registry-fork-" }),
        ),
      ),
      Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
    );
    yield* Effect.gen(function* () {
      const registry = yield* ProviderRegistry.ProviderRegistry;
      for (const change of [
        { displayName: "Account B" },
        { customIcon: { kind: "emoji" as const, emoji: "🧪" } },
      ]) {
        const next = yield* registry.streamChanges.pipe(
          Stream.runHead,
          Effect.forkChild({ startImmediately: true }),
        );
        Object.assign(shown, change);
        yield* PubSub.publish(changes, undefined);
        expect(Option.getOrThrow(yield* Fiber.join(next))[0]).toMatchObject(change);
      }
    }).pipe(Effect.provide(layer));
  }),
);
