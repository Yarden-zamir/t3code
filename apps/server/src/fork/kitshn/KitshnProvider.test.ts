import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import type { BackgroundNetworkOverrides } from "@t3tools/contracts/forkSettings";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ManagedPolicyDocument } from "@t3tools/contracts/managedPolicy";
import { ServerSettings as ServerSettingsSchema } from "@t3tools/contracts/settings";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import * as ServerSecretStore from "../../auth/ServerSecretStore.ts";
import * as ServerConfig from "../../config.ts";
import * as ServerEnvironment from "../../environment/ServerEnvironment.ts";
import * as EnvironmentTheme from "../../environmentTheme.ts";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import * as ManagedPolicy from "../../policy/ManagedPolicy.ts";
import * as ServerSettings from "../../serverSettings.ts";
import * as StorageCleanup from "../../storageCleanup.ts";
import * as ForkUpdates from "../ForkUpdates.ts";
import * as MachineHost from "../machineMap/MachineHost.ts";
import * as KitshnConnection from "./KitshnConnection.ts";
import {
  type FakeDaemonLine,
  fakeDaemon,
  TEST_MACHINE_ID,
  TEST_REGISTERED,
} from "./KitshnConnection.testkit.ts";
import * as KitshnGrants from "./KitshnGrants.ts";
import * as KitshnProvider from "./KitshnProvider.ts";
import * as KitshnSettingsSync from "./KitshnSettingsSync.ts";

const layerTest = ServerConfig.layerTest(process.cwd(), { prefix: "kitshn-provider-" }).pipe(
  Layer.provideMerge(NodeServices.layer),
);

const DESCRIPTOR = {
  environmentId: EnvironmentId.make("environment:kitshn"),
  label: "studio",
  platform: { os: "linux", arch: "x64" },
  serverVersion: "1.2.3",
  capabilities: { repositoryIdentity: false },
} as const;

/** The provider on the fake daemon at `socket`, with the services that it reads. */
const buildProvider = Effect.fn(function* (options: {
  readonly socket: string;
  readonly blockBackgroundNetwork: boolean;
  readonly backgroundNetworkOverrides?: BackgroundNetworkOverrides;
  readonly kitshnMcpOAuthAddress?: boolean;
  /** The environment descriptor; a fixed one by default. */
  readonly descriptor?: ServerEnvironment.ServerEnvironment["Service"]["getDescriptor"];
  readonly policy?: ManagedPolicyDocument;
}) {
  const config = yield* ServerConfig.ServerConfig;
  const settings = Context.get(
    yield* Layer.build(
      ServerSettings.layerTest({
        blockBackgroundNetwork: options.blockBackgroundNetwork,
        ...(options.backgroundNetworkOverrides === undefined
          ? {}
          : { backgroundNetworkOverrides: options.backgroundNetworkOverrides }),
        kitshnMcpOAuthAddress: options.kitshnMcpOAuthAddress ?? false,
      }),
    ),
    ServerSettings.ServerSettingsService,
  );
  const connection = Context.get(
    yield* Layer.build(KitshnConnection.layer),
    KitshnConnection.KitshnConnection,
  );
  const context = yield* Layer.build(
    KitshnProvider.layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          Layer.succeed(KitshnConnection.KitshnConnection, connection),
          Layer.succeed(ServerSettings.ServerSettingsService, settings),
          ManagedPolicy.layerTest(options.policy),
          Layer.succeed(ServerConfig.ServerConfig, { ...config, devUrl: undefined, port: 4321 }),
          Layer.mock(ForkUpdates.ForkUpdates)({ available: false }),
          Layer.mock(MachineHost.MachineHost)({
            supportedCommands: () => ["pauseScheduledTasks", "resumeScheduledTasks"],
            isDesktopCommand: () => false,
            supervised: true,
          }),
          Layer.mock(ServerEnvironment.ServerEnvironment)({
            getEnvironmentId: Effect.succeed(EnvironmentId.make("environment:kitshn")),
            getDescriptor: options.descriptor ?? Effect.succeed(DESCRIPTOR),
          }),
        ),
      ),
    ),
  ).pipe(
    Effect.provideService(HostProcess.Platform, "linux"),
    Effect.provideService(HostProcess.HomeDirectory, "/home/owner"),
    Effect.provideService(HostProcess.Environment, { KITSHN_PLUGINS_SOCKET: options.socket }),
  );
  return { provider: Context.get(context, KitshnProvider.KitshnProvider), settings, connection };
});

const decodeSavedSettings = Schema.decodeEffect(Schema.fromJsonString(ServerSettingsSchema));

const reloadMachine = Effect.fn("test.reloadMachine")(
  function* (machineId: string, stored: ReadonlyMap<string, unknown>) {
    const daemon = yield* fakeDaemon((line, reply) => {
      if (line.type !== "register") return false;
      reply({ type: "state", scope: "shared", rev: "1", blob: stored.get("shared") });
      reply({ type: "state", scope: "machine", rev: "2", blob: stored.get(machineId) });
      reply({ type: "reply", id: line.id, ok: true, data: { ...TEST_REGISTERED, machineId } });
      return true;
    });
    const { provider } = yield* buildProvider({
      socket: daemon.path,
      blockBackgroundNetwork: false,
    });
    yield* Effect.forkScoped(provider.run);
    yield* provider.connection.pipe(
      Stream.filter((status) => status.status === "registered"),
      Stream.runHead,
    );

    const sync = Context.get(
      yield* Layer.build(
        KitshnSettingsSync.layer.pipe(
          Layer.provide(Layer.succeed(KitshnProvider.KitshnProvider, provider)),
          Layer.provide(
            Layer.mock(KitshnGrants.KitshnGrants)({
              active: Effect.succeed(true),
              machine: Effect.succeed({ id: machineId, name: machineId }),
              trustsPeerOrigin: () => false,
              peerOrigins: () => [],
            }),
          ),
          Layer.provide(
            Layer.mock(EnvironmentTheme.EnvironmentThemeService)({ current: Effect.succeed([]) }),
          ),
        ),
      ),
      KitshnSettingsSync.KitshnSettingsSync,
    );
    const settings = yield* ServerSettings.ServerSettingsService;
    const changes = yield* settings.subscribeChanges;
    yield* Effect.forkScoped(sync.run);
    const applied = Option.getOrThrow(yield* Stream.runHead(changes));
    const fs = yield* FileSystem.FileSystem;
    const config = yield* ServerConfig.ServerConfig;
    const file = yield* fs.readFileString(config.settingsPath);
    const saved = yield* decodeSavedSettings(file);
    const state = Option.getOrThrow(yield* Stream.runHead(sync.clientState));
    expect(state.machine?.id).toBe(machineId);
    expect(state.joined).toBe(true);
    expect(saved.terminalThreads).toBe(true);
    expect(applied.recoverInterruptedTurns).toBe(saved.recoverInterruptedTurns);
    return { persisted: saved.recoverInterruptedTurns, client: state.settings.client };
  },
  Effect.scoped,
  Effect.provide(
    ServerSettings.layer.pipe(
      Layer.provide(ServerSecretStore.layer),
      Layer.provide(ManagedPolicy.layerTest()),
      Layer.provide(SqlitePersistence.layerMemory),
      Layer.provideMerge(layerTest),
      Layer.provide(NodeCrypto.layer),
    ),
    { local: true },
  ),
);

describe("KitshnProvider", () => {
  it.live(
    '"Block background network contact" holds kitshn back, registers once allowed, and stops when blocked again',
    () =>
      Effect.gen(function* () {
        const registered = yield* Deferred.make<void>();
        const registeredAgain = yield* Deferred.make<void>();
        let registers = 0;
        const daemon = yield* fakeDaemon((line) => {
          if (line.type === "register") {
            registers += 1;
            Deferred.doneUnsafe(registers === 1 ? registered : registeredAgain, Effect.void);
          }
          return false;
        });
        const { provider, settings } = yield* buildProvider({
          socket: daemon.path,
          // A machine that blocks kitshn; the test settings layer starts with every kind allowed.
          blockBackgroundNetwork: true,
          backgroundNetworkOverrides: { kitshn: "block" },
        });
        yield* Effect.forkScoped(provider.run);

        const held = yield* provider.connection.pipe(
          Stream.filter((connection) => connection.status === "off"),
          Stream.runHead,
        );
        expect(Option.getOrThrow(held).detail).toBe(
          'turned off by "Block background network contact"',
        );
        expect(daemon.received).toEqual([]);

        yield* settings
          .updateSettings({ backgroundNetworkOverrides: { kitshn: "allow" } })
          .pipe(Effect.orDie);
        yield* Deferred.await(registered);
        expect(daemon.received[0]).toMatchObject({ type: "register", plugin: "t3" });
        // Each pause has its way back, at the same level.
        expect(daemon.received[0]?.["ops"]).toEqual(
          expect.arrayContaining([
            { name: "t3.pause_scheduled_tasks", mode: "call", level: "control" },
            { name: "t3.resume_scheduled_tasks", mode: "call", level: "control" },
          ]),
        );

        yield* settings
          .updateSettings({ backgroundNetworkOverrides: { kitshn: "block" } })
          .pipe(Effect.orDie);
        yield* provider.connection.pipe(
          Stream.filter((connection) => connection.status === "off"),
          Stream.runHead,
        );
        yield* settings
          .updateSettings({ backgroundNetworkOverrides: { kitshn: "allow" } })
          .pipe(Effect.orDie);
        yield* Deferred.await(registeredAgain);
      }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.live.each([
    { kitshnMcpOAuthAddress: false, hostnames: ["t3-studio.example.com"] },
    {
      kitshnMcpOAuthAddress: true,
      hostnames: ["t3-studio.example.com", "t3-studio-mcp.example.com"],
    },
  ])(
    "makes a new bare card when kitshn lost the old one, and exposes it as the T3 site (MCP OAuth address $kitshnMcpOAuthAddress)",
    ({ kitshnMcpOAuthAddress, hostnames }) =>
      Effect.gen(function* () {
        const exposed = yield* Deferred.make<FakeDaemonLine>();
        const daemon = yield* fakeDaemon((line, reply) => {
          const ok = (data: unknown) => reply({ type: "reply", id: line.id, ok: true, data });
          switch (line.type) {
            case "register":
              // A push before the register reply reaches T3 first.
              reply({
                type: "state",
                blob: { appCardId: "card-old", settings: null, updateChannel: "nightly" },
                rev: "1",
                scope: "machine",
              });
              ok(TEST_REGISTERED);
              return true;
            case "call-op":
              if (line["op"] === "card.set_capability") {
                reply({
                  type: "reply",
                  id: line.id,
                  ok: false,
                  error: "card.set_capability: No card card-old.",
                  code: "not-found",
                });
              } else ok({ cardId: "card-new", changeId: "change-1" });
              return true;
            case "state-set":
              ok(null);
              return true;
            case "expose":
              ok(null);
              Deferred.doneUnsafe(exposed, Effect.succeed(line));
              return true;
            default:
              return false;
          }
        });
        const { provider, connection } = yield* buildProvider({
          socket: daemon.path,
          blockBackgroundNetwork: false,
          kitshnMcpOAuthAddress,
        });
        yield* Effect.forkScoped(provider.run);

        expect(yield* Deferred.await(exposed)).toEqual(
          expect.objectContaining({
            exposures: hostnames.map((hostname) => ({
              kind: "tunnel",
              cardId: "card-new",
              hostname,
              service: { kind: "port", port: 4321 },
            })),
          }),
        );
        const create = daemon.received.find((line) => line["op"] === "card.create");
        // A bare plugin call: no subject, Private on this machine, not public. The config pins the
        // site as the peer address, so a second exposure never becomes it.
        expect(create).toMatchObject({
          input: {
            name: "T3 on studio",
            roomId: "private",
            placeId: TEST_MACHINE_ID,
            capabilities: { "external:t3": { address: "t3-studio.example.com" } },
          },
        });
        expect(create).not.toHaveProperty("subject");
        expect(create?.["input"]).not.toHaveProperty("public");
        expect(daemon.received.find((line) => line.type === "state-set")).toMatchObject({
          scope: "machine",
          blob: { appCardId: "card-new" },
          expectedRev: "1",
        });
        const site = yield* connection.siteOrigin.pipe(
          Stream.filter((origin) => origin !== null),
          Stream.runHead,
        );
        expect(Option.getOrNull(site)).toBe("https://t3-studio.example.com");
      }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.live(
    "exposes the T3 site once machine-changed names the zone, for a daemon that T3 reached first",
    () =>
      Effect.gen(function* () {
        const exposed = yield* Deferred.make<FakeDaemonLine>();
        let pushed = false;
        const daemon = yield* fakeDaemon((line, reply) => {
          const ok = (data: unknown) => reply({ type: "reply", id: line.id, ok: true, data });
          switch (line.type) {
            case "register":
              reply({
                type: "state",
                blob: { appCardId: "card-1", settings: null, updateChannel: "nightly" },
                rev: "1",
                scope: "machine",
              });
              // The daemon has no `accepted` of kitshn yet: no zone, and the id as the name.
              ok({ ...TEST_REGISTERED, machineName: TEST_MACHINE_ID, zone: null });
              return true;
            case "call-op":
              ok(null);
              if (!pushed) {
                pushed = true;
                reply({ type: "machine-changed", machineName: "Studio", zone: "example.com" });
              }
              return true;
            case "expose":
              ok(null);
              Deferred.doneUnsafe(exposed, Effect.succeed(line));
              return true;
            default:
              return false;
          }
        });
        const { provider, connection } = yield* buildProvider({
          socket: daemon.path,
          blockBackgroundNetwork: false,
        });
        yield* Effect.forkScoped(provider.run);

        expect(yield* Deferred.await(exposed)).toMatchObject({
          exposures: [{ cardId: "card-1", hostname: "t3-studio.example.com" }],
        });
        const configs = daemon.received
          .filter((line) => line["op"] === "card.set_capability")
          .map((line) => line["input"]);
        expect(configs[0]).not.toHaveProperty("config.address");
        expect(configs.at(-1)).toMatchObject({
          capability: "external:t3",
          config: { address: "t3-studio.example.com" },
        });
        const site = yield* connection.siteOrigin.pipe(
          Stream.filter((origin) => origin !== null),
          Stream.runHead,
        );
        expect(Option.getOrNull(site)).toBe("https://t3-studio.example.com");
      }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.live("keeps the card up to date after a sync fails, and clears its error", () =>
    Effect.gen(function* () {
      let broken = false;
      const updated = yield* Deferred.make<void>();
      const daemon = yield* fakeDaemon((line, reply) => {
        const ok = (data: unknown) => reply({ type: "reply", id: line.id, ok: true, data });
        switch (line.type) {
          case "register":
            reply({
              type: "state",
              blob: { appCardId: "card-1", settings: null, updateChannel: "nightly" },
              rev: "1",
              scope: "machine",
            });
            // The first card sync after the registration hits a bug.
            broken = true;
            ok(TEST_REGISTERED);
            return true;
          case "call-op":
            ok(null);
            if (line["op"] === "card.set_data") Deferred.doneUnsafe(updated, Effect.void);
            return true;
          case "expose":
            ok(null);
            return true;
          default:
            return false;
        }
      });
      const { provider } = yield* buildProvider({
        socket: daemon.path,
        blockBackgroundNetwork: false,
        descriptor: Effect.suspend(() =>
          broken ? Effect.die(new Error("descriptor bug")) : Effect.succeed(DESCRIPTOR),
        ),
      });
      const stateWhere = (matches: (state: KitshnProvider.KitshnProviderState) => boolean) =>
        provider.state.pipe(Stream.filter(matches), Stream.runHead, Effect.map(Option.getOrThrow));
      yield* Effect.forkScoped(provider.run);

      const failed = yield* stateWhere((state) => state.cardError !== null);
      expect(failed.cardError).toBe("T3 could not update its card: descriptor bug");

      // The same connection syncs again: a machine change starts the next sync early.
      broken = false;
      const socket = yield* Effect.promise(() => daemon.socket);
      socket.write(
        `${JSON.stringify({ type: "machine-changed", machineName: "Studio", zone: "example.com" })}\n`,
      );
      yield* Deferred.await(updated);
      const recovered = yield* stateWhere((state) => state.cardError === null);
      expect(recovered.appCardId).toBe("card-1");
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.live("t3.set_setting persists overrides on one machine and refuses bad changes", () =>
    Effect.gen(function* () {
      const card = { cardId: "card-1" };
      const ops = {
        set: { ...card, scope: "server", key: "recoverInterruptedTurns", value: true },
        clientSet: { ...card, scope: "client", key: "inAppNotificationsEnabled", value: false },
        // A key of a removed setting still clears.
        clear: { ...card, scope: "server", key: "b" },
        local: { ...card, scope: "server", key: "mcpServers", value: [] },
        unknown: { ...card, scope: "server", key: "recoverInteruptedTurns", value: true },
        badValue: { ...card, scope: "server", key: "recoverInterruptedTurns", value: "yes" },
        badScope: { ...card, scope: "desk", key: "recoverInterruptedTurns", value: true },
        clearUnset: { ...card, scope: "client", key: "inAppNotificationsEnabled2" },
      };
      const otherMachine = "place-other";
      const stored = new Map<string, unknown>([
        [
          "shared",
          {
            settings: {
              server: { terminalThreads: true, recoverInterruptedTurns: false },
              client: { chatWidth: "wide", inAppNotificationsEnabled: true },
            },
          },
        ],
        [otherMachine, { appCardId: "card-2", settings: null, updateChannel: "nightly" }],
      ]);
      const answers: Array<FakeDaemonLine> = [];
      const results = yield* Deferred.make<ReadonlyArray<FakeDaemonLine>>();
      const caller = { leafId: "leaf-1", verifier: "place", externalId: "place-self/t3:thread-1" };
      const daemon = yield* fakeDaemon((line, reply) => {
        switch (line.type) {
          case "register":
            reply({
              type: "state",
              blob: {
                appCardId: "card-1",
                settings: { server: { a: 1, b: 2 }, client: {} },
                updateChannel: "nightly",
              },
              rev: "1",
              scope: "machine",
            });
            reply({ type: "reply", id: line.id, ok: true, data: TEST_REGISTERED });
            void daemon.socket.then((socket) => {
              for (const [id, input] of Object.entries(ops)) {
                socket.write(
                  `${JSON.stringify({ type: "op", id, op: "t3.set_setting", cardId: "card-1", caller, input })}\n`,
                );
              }
            });
            return true;
          case "state-set":
            stored.set(line["scope"] === "machine" ? TEST_MACHINE_ID : "shared", line["blob"]);
            reply({ type: "reply", id: line.id, ok: true, data: { rev: "2" } });
            return true;
          case "result":
            answers.push(line);
            if (answers.length === Object.keys(ops).length) {
              Deferred.doneUnsafe(results, Effect.succeed(answers));
            }
            return true;
          default:
            return line.type === "call-op" || line.type === "expose";
        }
      });
      const { provider } = yield* buildProvider({
        socket: daemon.path,
        blockBackgroundNetwork: false,
      });
      yield* Effect.forkScoped(provider.run);

      const okById = Object.fromEntries(
        (yield* Deferred.await(results)).map((line) => [line.id, line["ok"]]),
      );
      expect(okById).toEqual({
        set: true,
        clientSet: true,
        clear: true,
        local: false,
        unknown: false,
        badValue: false,
        badScope: false,
        clearUnset: false,
      });
      expect(stored.get(TEST_MACHINE_ID)).toEqual({
        appCardId: "card-1",
        settings: {
          server: { a: 1, recoverInterruptedTurns: true },
          client: { inAppNotificationsEnabled: false },
        },
        updateChannel: "nightly",
      });
      expect(yield* reloadMachine(TEST_MACHINE_ID, stored)).toEqual({
        persisted: true,
        client: { chatWidth: "wide", inAppNotificationsEnabled: false },
      });
      expect(yield* reloadMachine(otherMachine, stored)).toEqual({
        persisted: false,
        client: { chatWidth: "wide", inAppNotificationsEnabled: true },
      });
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );
});

describe("KitshnProvider reconnect", () => {
  it.live("keeps trying after a daemon restart and a defect, and shows why it reconnects", () =>
    Effect.gen(function* () {
      let broken = false;
      const first = yield* fakeDaemon();
      const { provider } = yield* buildProvider({
        socket: first.path,
        blockBackgroundNetwork: false,
        descriptor: Effect.suspend(() =>
          broken ? Effect.die(new Error("descriptor bug")) : Effect.succeed(DESCRIPTOR),
        ),
      });
      const statusWhere = (matches: (status: KitshnProvider.KitshnConnectionStatus) => boolean) =>
        provider.connection.pipe(
          Stream.filter(matches),
          Stream.runHead,
          Effect.map(Option.getOrThrow),
        );
      yield* Effect.forkScoped(provider.run);
      yield* statusWhere((status) => status.status === "registered");

      // The daemon restarts: its socket goes, and the next connect of T3 hits a defect.
      broken = true;
      yield* first.stop;
      const failed = yield* statusWhere(
        (status) =>
          status.status === "connecting" && status.detail?.includes("descriptor bug") === true,
      );
      expect(failed.detail).toContain("descriptor bug");

      broken = false;
      broken = false;
      const registered = yield* Deferred.make<void>();
      yield* fakeDaemon(
        (line) => {
          if (line.type === "register") Deferred.doneUnsafe(registered, Effect.void);
          return false;
        },
        { path: first.path },
      );
      yield* Deferred.await(registered);
      yield* statusWhere((status) => status.status === "registered");
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.live("names the socket group when T3 may not open the socket of the daemon", () =>
    Effect.gen(function* () {
      const daemon = yield* fakeDaemon();
      yield* (yield* FileSystem.FileSystem).chmod(daemon.path, 0o000);
      const { provider } = yield* buildProvider({
        socket: daemon.path,
        blockBackgroundNetwork: false,
      });
      yield* Effect.forkScoped(provider.run);
      const refused = yield* provider.connection.pipe(
        Stream.filter((status) => status.detail !== null),
        Stream.runHead,
        Effect.map(Option.getOrThrow),
      );
      expect(refused).toEqual({
        status: "connecting",
        detail: `T3 may not open the kitshn socket at ${daemon.path}. ${KitshnConnection.SOCKET_GROUP_HINT}`,
      });
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );
});

describe("siteHostname", () => {
  it("makes one DNS label of the machine name, or of the machine id without one", () => {
    const zone = "example.com";
    expect(
      KitshnProvider.siteHostname({ machineName: "Sam's MacBook Pro", machineId: "p1", zone }),
    ).toBe("t3-sam-s-macbook-pro.example.com");
    expect(KitshnProvider.siteHostname({ machineName: "🙂", machineId: "place_A1", zone })).toBe(
      "t3-place-a1.example.com",
    );
    expect(KitshnProvider.siteLabel(`${"a".repeat(59)} b`)).toBe("a".repeat(59));
    // The `-mcp` suffix fits in the same 63-character DNS label.
    const long = KitshnProvider.siteHostname(
      { machineName: "a".repeat(70), machineId: "p1", zone },
      "mcp",
    );
    expect(long).toBe(`t3-${"a".repeat(56)}-mcp.example.com`);
  });

  it.live("t3.storage_retention ops read at view level and run only with confirm", () =>
    Effect.gen(function* () {
      const card = { cardId: "card-1" };
      const ops = [
        ["status", "t3.storage_retention_status", { ...card, mode: "clear-all" }],
        ["dryRun", "t3.storage_retention_run", { ...card, mode: "clear-all" }],
        ["run", "t3.storage_retention_run", { ...card, mode: "clear-all", confirm: true }],
        ["bad", "t3.storage_retention_run", { ...card, mode: "everything", confirm: true }],
      ] as const;
      const runs: Array<string> = [];
      const preview = {
        mode: "clear-all",
        outputs: 3,
        estimatedBytes: 9000,
        finishedRuns: 2,
        activeRuns: 1,
        alsoRuns: [],
      } as const;
      const report = {
        trigger: "manual",
        startedAt: "2026-12-21T00:00:00.000Z",
        finishedAt: "2026-12-21T00:00:01.000Z",
        entries: [],
        counts: { removed: 0, kept: 0, failed: 0 },
        omittedCount: 0,
        bytesFreed: 0,
        toolOutputs: { mode: "clear-all", truncated: 0, cleared: 3, bytesRemoved: 9000 },
      } as const;
      // Settings and agents share these StorageCleanup calls; the server provides the service.
      const cleanup = StorageCleanup.StorageCleanup.of({
        runNow: Effect.sync(() => runs.push("configured")).pipe(Effect.as(report)),
        clearAllToolOutputs: Effect.sync(() => runs.push("clear-all")).pipe(Effect.as(report)),
        previewToolOutputRetention: () => Effect.succeed(preview),
        latestReport: Effect.succeed(null),
        reports: Stream.empty,
        drain: Effect.void,
      });
      const answers: Array<FakeDaemonLine> = [];
      const results = yield* Deferred.make<ReadonlyArray<FakeDaemonLine>>();
      const registered = yield* Deferred.make<FakeDaemonLine>();
      const caller = { leafId: "leaf-1", verifier: "place", externalId: "place-self/t3:thread-1" };
      const daemon = yield* fakeDaemon((line, reply) => {
        switch (line.type) {
          case "register":
            Deferred.doneUnsafe(registered, Effect.succeed(line));
            reply({ type: "reply", id: line.id, ok: true, data: TEST_REGISTERED });
            void daemon.socket.then((socket) => {
              for (const [id, op, input] of ops) {
                socket.write(
                  `${JSON.stringify({ type: "op", id, op, cardId: "card-1", caller, input })}\n`,
                );
              }
            });
            return true;
          case "result":
            answers.push(line);
            if (answers.length === ops.length)
              Deferred.doneUnsafe(results, Effect.succeed(answers));
            return true;
          default:
            return line.type === "call-op" || line.type === "expose" || line.type === "state-set";
        }
      });
      const { provider } = yield* buildProvider({
        socket: daemon.path,
        blockBackgroundNetwork: false,
      });
      yield* Effect.forkScoped(
        provider.run.pipe(Effect.provideService(StorageCleanup.StorageCleanup, cleanup)),
      );

      expect((yield* Deferred.await(registered))["ops"]).toEqual(
        expect.arrayContaining([
          { name: "t3.storage_retention_status", mode: "call", level: "view" },
          { name: "t3.storage_retention_run", mode: "call", level: "control" },
        ]),
      );
      const byId = Object.fromEntries(
        (yield* Deferred.await(results)).map((line) => [line.id, line]),
      );
      expect(byId["status"]).toMatchObject({
        ok: true,
        data: {
          preview,
          lastRun: null,
          lockedSettings: [],
          settings: { toolOutputTruncateAfterDays: 14, toolOutputClearAfterDays: 90 },
        },
      });
      expect(byId["dryRun"]).toMatchObject({ ok: true, data: { ran: false, preview } });
      expect(byId["run"]).toMatchObject({ ok: true, data: { ran: true, report } });
      expect(byId["bad"]).toMatchObject({ ok: false });
      // Only the confirmed call ran, and it ran Clear all.
      expect(runs).toEqual(["clear-all"]);
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.live("t3.set_setting refuses a key that the managed policy locks, before storing it", () =>
    Effect.gen(function* () {
      const card = { cardId: "card-1" };
      const ops = {
        locked: { ...card, scope: "server", key: "toolOutputClearAfterDays", value: null },
        free: { ...card, scope: "server", key: "toolOutputTruncateAfterDays", value: 30 },
      };
      const answers: Array<FakeDaemonLine> = [];
      const stored: Array<unknown> = [];
      const results = yield* Deferred.make<ReadonlyArray<FakeDaemonLine>>();
      const caller = { leafId: "leaf-1", verifier: "place", externalId: "place-self/t3:thread-1" };
      const daemon = yield* fakeDaemon((line, reply) => {
        switch (line.type) {
          case "register":
            reply({
              type: "state",
              blob: { appCardId: "card-1", settings: null, updateChannel: "nightly" },
              rev: "1",
              scope: "machine",
            });
            reply({ type: "reply", id: line.id, ok: true, data: TEST_REGISTERED });
            void daemon.socket.then((socket) => {
              for (const [id, input] of Object.entries(ops)) {
                socket.write(
                  `${JSON.stringify({ type: "op", id, op: "t3.set_setting", cardId: "card-1", caller, input })}\n`,
                );
              }
            });
            return true;
          case "state-set":
            stored.push(line["blob"]);
            reply({ type: "reply", id: line.id, ok: true, data: { rev: "2" } });
            return true;
          case "result":
            answers.push(line);
            if (answers.length === Object.keys(ops).length) {
              Deferred.doneUnsafe(results, Effect.succeed(answers));
            }
            return true;
          default:
            return line.type === "call-op" || line.type === "expose";
        }
      });
      const { provider } = yield* buildProvider({
        socket: daemon.path,
        blockBackgroundNetwork: false,
        policy: {
          schemaVersion: 1,
          organization: "Example Corp",
          settings: { toolOutputClearAfterDays: { value: 180, locked: true } },
        },
      });
      yield* Effect.forkScoped(provider.run);
      const byId = Object.fromEntries(
        (yield* Deferred.await(results)).map((line) => [line.id, line]),
      );
      expect(byId["locked"]).toMatchObject({ ok: false });
      expect(String(byId["locked"]?.["error"])).toContain("locked by Example Corp");
      expect(byId["free"]).toMatchObject({ ok: true });
      // Only the unlocked key reached the machine part.
      expect(JSON.stringify(stored)).not.toContain("toolOutputClearAfterDays");
      expect(JSON.stringify(stored)).toContain("toolOutputTruncateAfterDays");
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );
});
