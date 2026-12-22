import { describe, expect, it } from "@effect/vitest";
import {
  ProviderDriverKind,
  ProviderInstanceId,
  type ProviderInstanceConfigMap,
  type ServerProvider,
} from "@t3tools/contracts";
import type { AnyProviderDriver, ProviderInstance } from "@t3tools/provider-core/server/driver";
import * as SecretResolver from "@t3tools/secret-provider-core/server/SecretResolver";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import { makeProviderInstanceRegistry } from "./ProviderInstanceRegistry.ts";
import { buildUnavailableProviderSnapshot } from "./unavailableProviderSnapshot.ts";

const driverKind = ProviderDriverKind.make("fake");
const liveId = ProviderInstanceId.make("fake_work");
const ghostId = ProviderInstanceId.make("ghost_work");

const noSecrets = Layer.succeed(SecretResolver.SecretResolver, {
  label: (provider) => Effect.succeed(provider),
  read: () => Effect.die("no secrets in this test"),
  invalidate: () => Effect.void,
});

const driver: AnyProviderDriver = {
  driverKind,
  metadata: { displayName: "Fake" },
  configSchema: Schema.Unknown,
  defaultConfig: () => ({}),
  create: (input) =>
    Effect.gen(function* () {
      // A driver knows nothing of the icon; the registry adds it.
      const snapshot: ServerProvider = yield* buildUnavailableProviderSnapshot({
        driverKind,
        instanceId: input.instanceId,
        reason: "fake",
      });
      return {
        instanceId: input.instanceId,
        enabled: input.enabled,
        snapshot: {
          getSnapshot: Effect.succeed(snapshot),
          refresh: Effect.succeed(snapshot),
          streamChanges: Stream.make(snapshot),
        },
      } as unknown as ProviderInstance;
    }),
};

describe("ProviderInstanceRegistry custom icon (fork)", () => {
  it.effect("stamps the settings icon on live and unavailable snapshots", () =>
    Effect.gen(function* () {
      const configMap: ProviderInstanceConfigMap = {
        [liveId]: { driver: driverKind, customIcon: { kind: "emoji", emoji: "🧪" } },
        [ghostId]: {
          driver: ProviderDriverKind.make("ghostDriver"),
          customIcon: { kind: "lucide", name: "briefcase", color: "blue" },
        },
      };
      const { registry } = yield* makeProviderInstanceRegistry({ drivers: [driver], configMap });

      const live = yield* registry.getInstance(liveId);
      const expected = { kind: "emoji", emoji: "🧪" };
      expect((yield* live!.snapshot.getSnapshot).customIcon).toEqual(expected);
      expect((yield* live!.snapshot.refresh).customIcon).toEqual(expected);
      const streamed = yield* Stream.runCollect(live!.snapshot.streamChanges);
      expect(Array.from(streamed, (snapshot) => snapshot.customIcon)).toEqual([expected]);

      const [ghost] = yield* registry.listUnavailable;
      expect(ghost?.customIcon).toEqual({ kind: "lucide", name: "briefcase", color: "blue" });
    }).pipe(Effect.provide(noSecrets), Effect.scoped),
  );

  it.effect("keeps the live instance when only its custom icon changes", () =>
    Effect.gen(function* () {
      let closed = 0;
      const closing: AnyProviderDriver = {
        ...driver,
        create: (input) =>
          Effect.gen(function* () {
            yield* Effect.addFinalizer(() => Effect.sync(() => closed++));
            return yield* driver.create(input);
          }),
      };
      const entry = { driver: driverKind, enabled: false, displayName: "Account A" };
      const { registry, mutator } = yield* makeProviderInstanceRegistry({
        drivers: [closing],
        configMap: { [liveId]: entry },
      });
      const instance = yield* registry.getInstance(liveId);
      const changes = yield* registry.subscribeChanges;
      const customIcon = { kind: "emoji", emoji: "🧪" } as const;
      yield* mutator.reconcile({ [liveId]: { ...entry, customIcon } });
      expect(closed).toBe(0);
      expect(yield* registry.getInstance(liveId)).toBe(instance);
      yield* PubSub.take(changes);
      expect(yield* instance!.snapshot.getSnapshot).toMatchObject({ customIcon });
    }).pipe(Effect.provide(noSecrets), Effect.scoped),
  );
});
