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
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as CodexInstallation from "./CodexInstallation.ts";
import * as CodexManagedTokenBroker from "./CodexManagedTokenBroker.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { CodexSettings } from "@t3tools/contracts/settings";
import * as ProviderLatestVersions from "@t3tools/provider-core/server/ProviderLatestVersions";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as DateTime from "effect/DateTime";
import * as PubSub from "effect/PubSub";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as BackgroundPolicy from "../background/BackgroundPolicy.ts";
import * as ServerConfig from "../config.ts";
import * as ServerSettings from "../serverSettings.ts";
import { CodexDriver } from "./Drivers/CodexDriver.ts";
import * as ModelManifest from "./ModelManifest.ts";
import * as ResetCreditCoordinator from "./resetCreditCoordinator.ts";
import * as ProviderEventLoggers from "@t3tools/provider-core/server/ProviderEventLoggers";
import * as ProviderInstallationGate from "./ProviderInstallationGate.ts";
import * as ProviderOrchestrationAdapterInfrastructure from "./ProviderOrchestrationAdapterInfrastructure.ts";
import * as PortScanner from "../preview/PortScanner.ts";
import * as ProviderHostLive from "./ProviderHostLive.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";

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
      const icons = Effect.gen(function* () {
        // The same instance after each change: no session restarts.
        expect(yield* registry.getInstance(plainId)).toBe(plain);
        const live = (yield* registry.getInstance(liveId))!;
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

const layerTestHttpClient = Layer.succeed(
  HttpClient.HttpClient,
  HttpClient.make((request) =>
    Effect.succeed(HttpClientResponse.fromWeb(request, Response.json({ version: "0.0.0" }))),
  ),
);

const TEST_EPOCH = DateTime.makeUnsafe("1970-01-01T00:00:00.000Z");

const layerBackgroundPolicyAlwaysRun = Layer.succeed(
  BackgroundPolicy.BackgroundPolicy,
  BackgroundPolicy.BackgroundPolicy.of({
    reportClientActivity: () => Effect.void,
    removeRpcClient: () => Effect.void,
    snapshot: Effect.succeed({
      hostPower: {
        source: "unknown",
        idle: "unknown",
        idleSeconds: null,
        locked: "unknown",
        suspended: false,
        onBattery: "unknown",
        lowPowerMode: "unknown",
        thermalState: "unknown",
        stale: true,
        updatedAt: TEST_EPOCH,
      },
      leases: [],
      activeForegroundLeaseCount: 0,
      activeScopeKeys: [],
      shouldRunOpportunisticWork: true,
      updatedAt: TEST_EPOCH,
    }),
    shouldRunScopeWork: () => Effect.succeed(true),
    shouldRunOpportunisticWork: Effect.succeed(true),
    shouldRunHostWork: Effect.succeed(true),
  }),
);

const makeCodexConfig = (overrides: Partial<CodexSettings>): CodexSettings => ({
  enabled: false,
  binaryPath: "codex",
  homePath: "",
  shadowHomePath: "",
  launchArgs: "",
  customModels: [],
  ...overrides,
});

describe("ProviderInstanceRegistry — multi-instance codex slice", () => {
  const layerBaseInfra = Layer.mergeAll(
    NodeServices.layer,
    NodeCrypto.layer,
    layerTestHttpClient,
    ModelManifest.layerTest,
    ServerSettings.layerTest({ enableProviderUpdateChecks: false }),
    Layer.succeed(ServerEnvironment.ServerEnvironmentIdentity, {
      getEnvironmentId: Effect.succeed(EnvironmentId.make("00000000-0000-4000-8000-000000000001")),
    }),
    layerBackgroundPolicyAlwaysRun,
    Layer.succeed(
      ProviderEventLoggers.ProviderEventLoggers,
      ProviderEventLoggers.NoOpProviderEventLoggers,
    ),
    ProviderLatestVersions.layer,
    McpProviderSessions.layer,
    ProviderInstallationGate.layer,
    ResetCreditCoordinator.layerTest,
    Layer.succeed(
      CodexManagedTokenBroker.CodexManagedTokenBroker,
      CodexManagedTokenBroker.CodexManagedTokenBroker.of({
        endpoint: Effect.succeed("unused-private-pipe"),
        awaitIdle: Effect.void,
      }),
    ),
  );

  const layerBaseDeps = Layer.mergeAll(
    ServerSecretStore.layer,
    SecretResolver.layer({ drivers: [], secretProviders: Effect.succeed({}) }),
    CodexInstallation.CodexInstallation.layer.pipe(
      Layer.provide(Layer.succeed(HostProcess.Environment, {})),
    ),
  ).pipe(
    Layer.provideMerge(
      ServerConfig.layerTest(process.cwd(), {
        prefix: "provider-instance-registry-test",
      }),
    ),
    Layer.provideMerge(layerBaseInfra),
  );

  const layerBase = ProviderHostLive.layer.pipe(Layer.provideMerge(layerBaseDeps));

  const layerTest = ProviderOrchestrationAdapterInfrastructure.layer.pipe(
    Layer.provide(SqlitePersistence.layerMemory),
    Layer.provideMerge(PortScanner.layerTest),
    Layer.provideMerge(layerBase),
  );

  // Fork: a custom icon is presentation too.
  it.effect.each([
    { displayName: "Renamed" },
    { customIcon: { kind: "emoji" as const, emoji: "🧪" } },
  ])("keeps the live instance when only %o changes", (presentation) =>
    Effect.gen(function* () {
      let closed = 0;
      const driver: typeof CodexDriver = {
        ...CodexDriver,
        create: (input) =>
          Effect.gen(function* () {
            const instance = yield* CodexDriver.create(input);
            yield* Effect.addFinalizer(() => Effect.sync(() => closed++));
            return instance;
          }),
      };
      const instanceId = ProviderInstanceId.make("account-a");
      const entry = {
        driver: CodexDriver.driverKind,
        enabled: false,
        displayName: "Account A",
        config: makeCodexConfig({}),
      };
      const { registry, mutator } = yield* makeProviderInstanceRegistry({
        drivers: [driver],
        configMap: { [instanceId]: entry },
      });
      const instance = yield* registry.getInstance(instanceId);
      const changes = yield* registry.subscribeChanges;
      yield* mutator.reconcile({ [instanceId]: { ...entry, ...presentation } });
      expect(closed).toBe(0);
      expect(yield* registry.getInstance(instanceId)).toBe(instance);
      yield* PubSub.take(changes);
      expect(yield* instance!.snapshot.getSnapshot).toMatchObject(presentation);
    }).pipe(Effect.provide(layerTest)),
  );
});
