import { describe, expect, it } from "@effect/vitest";
import {
  ProviderDriverKind,
  ProviderInstanceId,
  type ProviderInstanceConfigMap,
} from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import type { AnyProviderDriver, ProviderInstance } from "@t3tools/provider-core/server/driver";
import * as SecretResolver from "@t3tools/secret-provider-core/server/SecretResolver";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import { withProviderTypeIcons } from "../fork/providerInstanceCustomIcon.ts";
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
});

describe("ProviderInstanceRegistry icon of the kind (fork)", () => {
  const own = { kind: "emoji" as const, emoji: "🧪" };
  const ofType = { kind: "lucide" as const, name: "cloud", color: "blue" as const };
  const plainId = ProviderInstanceId.make("fake_plain");
  const instances: ProviderInstanceConfigMap = {
    [liveId]: { driver: driverKind, customIcon: own },
    [plainId]: { driver: driverKind },
  };

  it.effect("shows own icon, then icon of the kind, then logo, and keeps the instance live", () =>
    Effect.gen(function* () {
      const { registry, mutator } = yield* makeProviderInstanceRegistry({
        drivers: [driver],
        configMap: instances,
      });
      const plain = (yield* registry.getInstance(plainId))!;
      const live = (yield* registry.getInstance(liveId))!;
      const icons = Effect.gen(function* () {
        // The same instances after each change: no session restarts.
        expect(yield* registry.getInstance(plainId)).toBe(plain);
        expect(yield* registry.getInstance(liveId)).toBe(live);
        return [
          (yield* live.snapshot.getSnapshot).customIcon,
          (yield* plain.snapshot.getSnapshot).customIcon,
        ];
      });
      const reconcile = (map: ProviderInstanceConfigMap, typeIcons: { fake?: typeof ofType }) =>
        mutator.reconcile(withProviderTypeIcons(map, typeIcons as Record<string, typeof ofType>));

      expect(yield* icons).toEqual([own, undefined]);
      yield* reconcile(instances, { fake: ofType });
      expect(yield* icons).toEqual([own, { ...ofType, fromType: true }]);
      yield* reconcile({ ...instances, [liveId]: { driver: driverKind } }, { fake: ofType });
      expect((yield* icons)[0]).toEqual({ ...ofType, fromType: true });
      yield* reconcile(instances, {});
      expect(yield* icons).toEqual([own, undefined]);
    }).pipe(Effect.provide(noSecrets), Effect.scoped),
  );
});
