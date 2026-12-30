import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ORCHESTRATION_PROTOCOL_VERSION } from "@t3tools/contracts/environment";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

import * as ClientCapabilities from "../platform/capabilities.ts";
import * as Persistence from "../platform/persistence.ts";
import {
  type ConnectionCatalogDocument,
  EMPTY_CONNECTION_CATALOG_DOCUMENT,
  registerConnectionInCatalog,
  removeConnectionFromCatalog,
  setConnectionEnabledInCatalog,
} from "../platform/storageDocument.ts";
import { reconnectWithToken } from "../fork/tokenReconnect.ts";
import { putCredentialInCatalog, updateRoutesInCatalog } from "../platform/forkCatalogUpdates.ts";
import * as RpcHttp from "../rpc/http.ts";
import * as Connectivity from "./connectivity.ts";
import * as ConnectionCredentialStore from "./credentialStore.ts";
import * as ConnectionDriver from "./driver.ts";
import { ConnectionBlockedError } from "./model.ts";
import * as ConnectionOnboarding from "./onboarding.ts";
import * as ConnectionProfileStore from "./profileStore.ts";
import {
  makePullRequestRoutingPermissions,
  PullRequestRoutingPermissions,
} from "./pullRequestRoutingPermissions.ts";
import * as EnvironmentRegistry from "./registry.ts";
import { connectionRouteId } from "./routes.ts";
import * as ConnectionWakeups from "./wakeups.ts";

const macId = EnvironmentId.make("environment-mac");
const noSsh = new ConnectionBlockedError({ reason: "unsupported", detail: "A phone has no SSH." });
const pairingUrl = "https://t3-mac.example.com/#token=CODE";

/** The real registry and pairing over an in-memory catalog. The machine answers at `release`. */
const startApp = Effect.fn("startApp")(function* () {
  let document: ConnectionCatalogDocument = EMPTY_CONNECTION_CATALOG_DOCUMENT;
  const update = (change: (current: ConnectionCatalogDocument) => ConnectionCatalogDocument) =>
    Effect.sync(() => {
      document = change(document);
    });
  const asked = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const gate = { hold: false };
  const machine = (async (input) => {
    if (String(input).endsWith("/oauth/token")) {
      if (gate.hold) {
        asked.resolve();
        await release.promise;
      }
      return Response.json({
        access_token: "session",
        issued_token_type: "urn:ietf:params:oauth:token-type:access_token",
        token_type: "Bearer",
        expires_in: 3600,
        scope: "orchestration:read",
      });
    }
    return Response.json({
      environmentId: macId,
      label: "Mac",
      platform: { os: "darwin", arch: "arm64" },
      serverVersion: "0.0.0-test",
      orchestrationProtocolVersion: ORCHESTRATION_PROTOCOL_VERSION,
      capabilities: { repositoryIdentity: true },
    });
  }) satisfies typeof fetch;
  const nothing = Effect.void;
  const parts = Layer.mergeAll(
    RpcHttp.layerRemoteHttpClient(machine),
    Layer.succeed(Persistence.ConnectionTargetStore, {
      list: Effect.sync(() => document.targets),
      listDisabled: Effect.sync(() => document.disabledEnvironmentIds),
      listRemoved: Effect.sync(() => document.removedEnvironmentIds ?? []),
      listUnlisted: Effect.succeed([]),
      listPinned: Effect.succeed([]),
      listLastConnectedRoutes: Effect.succeed(new Map()),
    }),
    Layer.succeed(Persistence.ConnectionRegistrationStore, {
      register: (registration, routes) =>
        update((current) => registerConnectionInCatalog(current, registration, routes)),
      setRoutes: (id, routes, known) =>
        update((current) => updateRoutesInCatalog(current, id, routes, known)),
      remove: (id, options) =>
        update((current) => removeConnectionFromCatalog(current, id, options)),
      setEnabled: (id, enabled) =>
        update((current) => setConnectionEnabledInCatalog(current, id, enabled)),
      forgetRemoved: nothing,
      setPinned: () => nothing,
      setLastConnectedRoute: () => nothing,
    }),
    Layer.succeed(Persistence.EnvironmentOwnedDataCleanup, { clear: () => nothing }),
    Layer.succeed(Persistence.EnvironmentCacheStore, {
      loadShell: () => Effect.succeedNone,
      saveShell: () => nothing,
      loadThread: () => Effect.succeedNone,
      saveThread: () => nothing,
      saveThreadIfNewer: () => Effect.succeed(false),
      removeThread: () => nothing,
      loadServerConfig: () => Effect.succeedNone,
      saveServerConfig: () => nothing,
      loadVcsRefs: () => Effect.succeedNone,
      saveVcsRefs: () => nothing,
      removeVcsRefs: () => nothing,
      clearVcsRefs: () => nothing,
      clear: () => nothing,
    }),
    Layer.succeed(ConnectionProfileStore.ConnectionProfileStore, {
      get: () => Effect.succeedNone,
      put: () => nothing,
      remove: () => nothing,
    }),
    Layer.succeed(ConnectionCredentialStore.ConnectionCredentialStore, {
      get: () => Effect.succeedNone,
      put: (id, credential) => update((current) => putCredentialInCatalog(current, id, credential)),
      remove: () => nothing,
    }),
    Layer.effect(
      PullRequestRoutingPermissions,
      makePullRequestRoutingPermissions({ read: Effect.succeed([]), write: () => nothing }),
    ),
    Layer.succeed(Connectivity.Connectivity, {
      status: Effect.succeed("offline" as const),
      changes: Stream.empty,
    }),
    Layer.succeed(ConnectionWakeups.ConnectionWakeups, { changes: Stream.empty }),
    Layer.succeed(ConnectionDriver.ConnectionDriver, {
      connect: () => Effect.never,
      preflight: () => Effect.never,
      checkHost: () => Effect.never,
    }),
    Layer.succeed(ClientCapabilities.ClientPresentation, {
      metadata: { label: "Phone", deviceType: "mobile", surface: "mobile" },
    }),
    Layer.succeed(ClientCapabilities.SshEnvironmentGateway, {
      provision: () => Effect.fail(noSsh),
      prepare: () => Effect.fail(noSsh),
      disconnect: () => nothing,
    }),
  );
  const services = yield* Layer.build(
    ConnectionOnboarding.layer.pipe(
      Layer.provideMerge(EnvironmentRegistry.layer),
      Layer.provide(parts),
    ),
  );
  const { registry, onboarding } = yield* Effect.all({
    registry: EnvironmentRegistry.EnvironmentRegistry,
    onboarding: ConnectionOnboarding.ConnectionOnboarding,
  }).pipe(Effect.provide(services));
  yield* onboarding.registerPairing({ pairingUrl });
  return {
    registry,
    onboarding,
    mac: SubscriptionRef.get(registry.entries).pipe(
      Effect.map((entries) => Option.fromUndefinedOr(entries.get(macId))),
    ),
    stored: () => document,
    /** Pairs, and does `meanwhile` while the machine has not answered yet. */
    pairWhile: <E>(
      input: ConnectionOnboarding.PairingConnectionInput,
      meanwhile: Effect.Effect<void, E>,
    ) =>
      Effect.gen(function* () {
        gate.hold = true;
        const pairing = yield* Effect.forkChild(onboarding.registerPairing(input));
        yield* Effect.promise(() => asked.promise);
        yield* meanwhile;
        release.resolve();
        yield* Fiber.join(pairing);
      }),
  };
});

describe("automatic pairing", () => {
  it.effect("keeps a machine off that somebody switched off while it paired", () =>
    Effect.gen(function* () {
      const app = yield* startApp();
      yield* app.pairWhile(
        { pairingUrl, expectedEnvironmentId: macId, automatic: { onlyIf: (saved) => saved } },
        app.registry.setEnabled(macId, false),
      );
      expect(Option.map(yield* app.mac, (entry) => entry.enabled)).toEqual(Option.some(false));
      expect(app.stored().disabledEnvironmentIds).toEqual([macId]);
    }).pipe(Effect.scoped),
  );

  it.effect("keeps a machine removed that somebody removed while it paired", () =>
    Effect.gen(function* () {
      const app = yield* startApp();
      yield* app.pairWhile(
        { pairingUrl, expectedEnvironmentId: macId, automatic: { onlyIf: (saved) => saved } },
        app.registry.remove(macId),
      );
      expect(yield* app.mac).toEqual(Option.none());
      expect(app.stored().targets).toEqual([]);
      // Somebody adds it again.
      yield* app.onboarding.registerPairing({ pairingUrl });
      expect(Option.isSome(yield* app.mac)).toBe(true);
    }).pipe(Effect.scoped),
  );

  it.effect("a changed token does not turn a machine on that is switched off", () =>
    Effect.gen(function* () {
      const app = yield* startApp();
      const reconnect = reconnectWithToken(macId).pipe(
        Effect.provideService(EnvironmentRegistry.EnvironmentRegistry, app.registry),
      );
      yield* app.registry.setEnabled(macId, false);
      yield* reconnect;
      expect(Option.map(yield* app.mac, (entry) => entry.enabled)).toEqual(Option.some(false));
      expect(app.stored().disabledEnvironmentIds).toEqual([macId]);
    }).pipe(Effect.scoped),
  );

  it.effect("an invite brings a removed machine back, but turns none on", () =>
    Effect.gen(function* () {
      const app = yield* startApp();
      yield* app.registry.setEnabled(macId, false);
      yield* app.onboarding.registerPairing({ pairingUrl, automatic: {} });
      expect(Option.map(yield* app.mac, (entry) => entry.enabled)).toEqual(Option.some(false));
      yield* app.registry.remove(macId);
      yield* app.onboarding.registerPairing({ pairingUrl, automatic: {} });
      expect(Option.map(yield* app.mac, (entry) => entry.enabled)).toEqual(Option.some(true));
    }).pipe(Effect.scoped),
  );

  it.effect("an invite stores a removed machine again, and its later changes apply", () =>
    Effect.gen(function* () {
      const app = yield* startApp();
      // The switch of the repair, which an invite does not take over to the machine added again.
      expect(yield* app.registry.setEnabled(macId, false)).toBe(true);
      expect(yield* app.registry.setEnabled(macId, false)).toBe(false);
      expect(app.stored().disabledEnvironmentIds).toEqual([macId]);
      yield* app.registry.remove(macId);
      expect(app.stored()).toMatchObject({
        targets: [],
        credentials: [],
        disabledEnvironmentIds: [],
      });
      yield* app.onboarding.registerPairing({ pairingUrl, automatic: {} });
      expect(app.stored().removedEnvironmentIds).toEqual([]);
      expect(app.stored().credentials).toHaveLength(1);
      expect(yield* app.registry.setEnabled(macId, false)).toBe(true);
      expect(app.stored().disabledEnvironmentIds).toEqual([macId]);
    }).pipe(Effect.scoped),
  );

  it.effect("a machine with a new address keeps both routes, until the person removes one", () =>
    Effect.gen(function* () {
      const app = yield* startApp();
      const [old] = app.stored().targets.map(connectionRouteId);
      yield* app.onboarding.registerPairing({
        pairingUrl: "https://t3-studio.example.com/#token=CODE",
        expectedEnvironmentId: macId,
      });
      const both = app.stored().targets.map(connectionRouteId);
      expect(both).toHaveLength(2);
      expect(both).toContain(old);
      yield* app.registry.reorderRoutes(macId, both.toReversed());
      expect(app.stored().targets.map(connectionRouteId)).toEqual(both.toReversed());
      yield* app.registry.removeRoute(macId, old!);
      const profiles = app.stored().profiles.map((profile) => profile.connectionId);
      expect(app.stored().targets.map(connectionRouteId)).toEqual(profiles);
      expect(profiles).not.toContain(old);
      expect(Option.isSome(yield* app.mac)).toBe(true);
    }).pipe(Effect.scoped),
  );
});
