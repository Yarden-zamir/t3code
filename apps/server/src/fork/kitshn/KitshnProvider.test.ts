// oxlint-disable effecttsgo/node-builtin-import -- a stand-in link proxy on a real Unix socket.
import * as NodeHttp from "node:http";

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
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as ServerSecretStore from "../../auth/ServerSecretStore.ts";
import * as ServerConfig from "../../config.ts";
import * as ServerEnvironment from "../../environment/ServerEnvironment.ts";
import * as EnvironmentTheme from "../../environmentTheme.ts";
import { descriptorOf } from "../../peer/PeerLinks.testkit.ts";
import * as PeerLinks from "../../peer/PeerLinks.ts";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import * as ManagedPolicy from "../../policy/ManagedPolicy.ts";
import * as ServerSettings from "../../serverSettings.ts";
import * as StorageCleanup from "../../storageCleanup.ts";
import * as ForkUpdates from "../ForkUpdates.ts";
import * as MachineHost from "../machineMap/MachineHost.ts";
import { LINKS_UNKNOWN } from "../machineMap/machineAccess.ts";
import * as MachinePeers from "../machineMap/MachinePeers.ts";
import * as KitshnConnection from "./KitshnConnection.ts";
import {
  type FakeDaemonLine,
  fakeDaemon,
  memoryDaemon,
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

const SHARED_RULES = [{ key: "mod+j", command: "terminal.toggle" }];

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
        const writing = yield* Deferred.make<void>();
        const daemon = yield* fakeDaemon((line) => {
          if (line.type === "register") {
            registers += 1;
            Deferred.doneUnsafe(registers === 1 ? registered : registeredAgain, Effect.void);
          }
          if (line.type === "state-set") Deferred.doneUnsafe(writing, Effect.void);
          return false;
        });
        const { provider, settings, connection } = yield* buildProvider({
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

        yield* provider.connection.pipe(
          Stream.filter((status) => status.status === "registered"),
          Stream.runHead,
        );
        // The daemon never answers this write, and the next one waits for its lock.
        const sent = yield* Effect.forkChild(
          Effect.flip(provider.updateSharedSettings(() => ({ server: { a: 1 }, client: {} }))),
        );
        yield* Deferred.await(writing);
        const queued = yield* Effect.forkChild(
          Effect.flip(provider.updateSharedSettings(() => ({ server: { a: 2 }, client: {} }))),
          {
            startImmediately: true,
          },
        );
        yield* settings
          .updateSettings({ backgroundNetworkOverrides: { kitshn: "block" } })
          .pipe(Effect.orDie);
        yield* provider.connection.pipe(
          Stream.filter((connection) => connection.status === "off"),
          Stream.runHead,
        );
        // No restart of the daemon: nothing of the connection stays, and no write waits for it.
        expect(yield* connection.current).toBeNull();
        expect(Option.getOrThrow(yield* Stream.runHead(provider.state)).peers).toEqual([]);
        expect(connection.peers()).toEqual([]);
        expect(yield* Fiber.join(sent)).toMatchObject({ message: "T3 closed the plugin socket" });
        expect(yield* Fiber.join(queued)).toBeInstanceOf(KitshnConnection.KitshnRequestError);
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

  it.live(
    "t3.set_setting changes one machine, t3.set_shared_setting all, and both refuse bad changes",
    () =>
      Effect.gen(function* () {
        const card = { cardId: "card-1" };
        const ops = {
          set: { ...card, scope: "server", key: "recoverInterruptedTurns", value: true },
          clientSet: { ...card, scope: "client", key: "inAppNotificationsEnabled", value: false },
          // A key of a removed setting still clears.
          clear: { ...card, scope: "server", key: "b" },
          local: { ...card, scope: "server", key: "mcpServers", value: [] },
          allMachines: { ...card, scope: "server", key: "providerTypeIcons", value: {} },
          unknown: { ...card, scope: "server", key: "recoverInteruptedTurns", value: true },
          badValue: { ...card, scope: "server", key: "recoverInterruptedTurns", value: "yes" },
          badScope: { ...card, scope: "desk", key: "recoverInterruptedTurns", value: true },
          clearUnset: { ...card, scope: "client", key: "inAppNotificationsEnabled2" },
        };
        const sharedOps = {
          shareRules: { ...card, scope: "server", key: "keybindings", value: SHARED_RULES },
          shareClear: { ...card, scope: "client", key: "chatWidth" },
          // This machine has its own value from `clientSet`.
          shareHidden: { ...card, scope: "client", key: "inAppNotificationsEnabled", value: true },
          shareLocal: { ...card, scope: "server", key: "mcpServers", value: [] },
          // The machine keeps its own value, but there is no shared one left to use.
          shareGone: { ...card, scope: "server", key: "recoverInterruptedTurns" },
          shareBadRules: {
            ...card,
            scope: "server",
            key: "keybindings",
            value: [{ key: "mod+j" }],
          },
          shareClearUnset: { ...card, scope: "server", key: "b" },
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
        const revs = new Map<unknown, number>();
        const pushes: Array<object> = [];
        /** Like kitshn: only the current revision writes. The push waits until T3 read the answer. */
        const storeWrite = (line: FakeDaemonLine, reply: (message: object) => void) => {
          const { scope, blob } = line;
          const rev = revs.get(scope) ?? 1;
          if (line["expectedRev"] !== String(rev)) {
            reply({ type: "reply", id: line.id, ok: false, error: `is at revision ${rev}` });
            return true;
          }
          revs.set(scope, rev + 1);
          stored.set(scope === "machine" ? TEST_MACHINE_ID : "shared", blob);
          reply({ type: "reply", id: line.id, ok: true, data: null });
          pushes.push({ type: "state", scope, blob, rev: String(rev + 1) });
          return true;
        };
        const answers: Array<FakeDaemonLine> = [];
        const results = yield* Deferred.make<ReadonlyArray<FakeDaemonLine>>();
        const caller = {
          leafId: "leaf-1",
          verifier: "place",
          externalId: "place-self/t3:thread-1",
        };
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
              reply({ type: "state", scope: "shared", rev: "1", blob: stored.get("shared") });
              reply({ type: "reply", id: line.id, ok: true, data: TEST_REGISTERED });
              void daemon.socket.then((socket) => {
                for (const [op, inputs] of [
                  ["t3.set_setting", ops],
                  ["t3.set_shared_setting", sharedOps],
                ] as const) {
                  for (const [id, input] of Object.entries(inputs)) {
                    socket.write(
                      `${JSON.stringify({ type: "op", id, op, cardId: "card-1", caller, input })}\n`,
                    );
                  }
                }
              });
              return true;
            case "state-set":
              return storeWrite(line, reply);
            case "result":
              for (const push of pushes.splice(0)) reply(push);
              answers.push(line);
              if (answers.length === Object.keys({ ...ops, ...sharedOps }).length) {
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

        const lines = yield* Deferred.await(results);
        const okById = Object.fromEntries(lines.map((line) => [line.id, line["ok"]]));
        // An approval of the op for one machine never covers this one, and its text says why.
        expect(daemon.received[0]?.["ops"]).toContainEqual({
          name: "t3.set_shared_setting",
          mode: "call",
          level: "control",
          ask: { text: expect.stringContaining("setting {key} on all machines") },
        });
        expect(lines.find((line) => line.id === "shareHidden")?.["data"]).toMatchObject({
          note: expect.stringContaining("This machine keeps its own inAppNotificationsEnabled"),
        });
        expect(lines.find((line) => line.id === "shareGone")?.["data"]).toEqual({
          scope: "server",
          key: "recoverInterruptedTurns",
        });
        expect(okById).toEqual({
          set: true,
          clientSet: true,
          clear: true,
          local: false,
          allMachines: false,
          unknown: false,
          badValue: false,
          badScope: false,
          clearUnset: false,
          shareRules: true,
          shareClear: true,
          shareHidden: true,
          shareLocal: false,
          shareGone: true,
          shareBadRules: false,
          shareClearUnset: false,
        });
        expect(stored.get("shared")).toEqual({
          settings: {
            server: {
              terminalThreads: true,
              keybindings: SHARED_RULES,
            },
            client: { inAppNotificationsEnabled: true },
          },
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
          client: { inAppNotificationsEnabled: false },
        });
        expect(yield* reloadMachine(otherMachine, stored)).toEqual({
          persisted: false,
          client: { inAppNotificationsEnabled: true },
        });
      }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );
});

const peerOf = (name: string): KitshnConnection.Peer => ({
  cardId: `card-${name}`,
  machineId: `place-${name}`,
  address: `${name}.example.com`,
  capabilities: ["external:t3"],
  level: "control",
});
const answerWith = (...names: ReadonlyArray<string>) =>
  Effect.succeed({
    ok: true as const,
    data: { ...TEST_REGISTERED, peers: names.map(peerOf) },
  });

/** T3 on a daemon in memory that reaches `b` and `c`, registered for a minute. */
const registeredForAMinute = Effect.fn(function* (
  first: Parameters<Effect.Success<typeof memoryDaemon>["start"]>[0] = answerWith("b", "c"),
) {
  const daemon = yield* memoryDaemon;
  yield* daemon.start(first);
  let broken = false;
  const { provider, connection } = yield* buildProvider({
    socket: "in memory",
    blockBackgroundNetwork: false,
    descriptor: Effect.suspend(() =>
      broken ? Effect.die(new Error("descriptor bug")) : Effect.succeed(DESCRIPTOR),
    ),
  });
  const links = Context.get(
    yield* Layer.build(
      MachinePeers.layer.pipe(
        Layer.provide(
          Layer.mergeAll(
            Layer.succeed(KitshnProvider.KitshnProvider, provider),
            Layer.mock(KitshnGrants.KitshnGrants)({
              trustsPeerOrigin: () => false,
              peerOrigins: () => [],
            }),
            Layer.mock(ServerEnvironment.ServerEnvironment)({
              getDescriptor: Effect.succeed(descriptorOf("studio", "Studio")),
            }),
          ),
        ),
      ),
    ),
    PeerLinks.PeerLinks,
  );
  yield* Effect.forkScoped(
    provider.run.pipe(Effect.provideService(KitshnConnection.PluginSocket, daemon.socket)),
  );
  yield* connection.siteOrigin.pipe(
    Stream.filter((origin) => origin !== null),
    Stream.runHead,
  );
  yield* TestClock.adjust("1 minute");
  /** Each status and site address from now on, as the page and the webhook URLs show them. */
  const shown = new Set<string | null>();
  yield* Stream.merge(
    provider.connection.pipe(Stream.map((status) => status.status)),
    connection.siteOrigin,
  ).pipe(
    Stream.runForEach((value) => Effect.sync(() => shown.add(value))),
    Effect.forkScoped,
  );
  return {
    daemon,
    provider,
    connection,
    links,
    shown,
    breakDescriptor: () => {
      broken = true;
    },
    /** The machines of the list. None runs here, so each one is there but unreachable. */
    machines: links.list.pipe(
      Effect.map((listed) => listed.map((link) => String(link.environmentId))),
    ),
    callB: links.resolve(EnvironmentId.make("machine:place-b")).pipe(Effect.flip),
  };
});
const SHOWN_WHILE_REGISTERED = new Set(["registered", "https://t3-studio.example.com"]);

describe("KitshnProvider restart of the daemon", () => {
  it.effect("knows an empty shared part from one that did not arrive, on each connection", () =>
    Effect.gen(function* () {
      const { daemon, provider } = yield* registeredForAMinute();
      const whole = { machineId: TEST_MACHINE_ID, settings: null, sharedSettings: null };
      const now = provider.settingsParts.pipe(Stream.runHead, Effect.map(Option.getOrThrow));
      expect(yield* now).toEqual(whole);
      expect(daemon.sharedWrites()).toBe(1);

      // Nothing of the closed connection counts for the next one.
      const seen: Array<KitshnProvider.KitshnSettingsParts> = [];
      yield* daemon.stop;
      yield* provider.settingsParts.pipe(
        Stream.runForEach((parts) => Effect.sync(() => seen.push(parts))),
        Effect.forkScoped,
      );
      yield* daemon.start(answerWith("b", "c"));
      yield* TestClock.adjust("5 seconds");
      expect(seen).toContainEqual({});
      expect(yield* now).toEqual(whole);
      expect(daemon.sharedWrites()).toBe(1);

      // Each card poll says the same object again, for a record that could not be written.
      const before = seen.length;
      yield* TestClock.adjust("15 seconds");
      expect(seen.length).toBeGreaterThan(before);
      expect(seen.at(-1)).toBe(seen[before - 1]);
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("warns once when kitshn stores no empty part, and never for a part that exists", () => {
    const warnings: Array<string> = [];
    const logger = Logger.make(({ logLevel, message }) => {
      if (logLevel === "Warn") warnings.push(String(message));
    });
    return Effect.gen(function* () {
      const daemon = yield* memoryDaemon;
      daemon.refuseWrites("The state of t3 is at revision 5, not none.");
      yield* daemon.start(answerWith("b"));
      const { provider } = yield* buildProvider({
        socket: "in memory",
        blockBackgroundNetwork: false,
      });
      yield* Effect.forkScoped(
        provider.run.pipe(Effect.provideService(KitshnConnection.PluginSocket, daemon.socket)),
      );
      yield* TestClock.adjust("1 minute");
      const claims = () => warnings.filter((text) => text.includes("no empty shared state"));
      expect(claims()).toEqual([]);
      daemon.refuseWrites("kitshn is paused, so it keeps no new plugin state.");
      yield* TestClock.adjust("2 minutes");
      expect(claims()).toEqual([expect.stringContaining("kitshn is paused")]);
    }).pipe(Effect.scoped, Effect.provide(Layer.merge(layerTest, Logger.layer([logger]))));
  });

  it.effect("a change that changes nothing makes no revision", () =>
    Effect.gen(function* () {
      const { daemon, provider } = yield* registeredForAMinute();
      const before = daemon.sharedWrites();
      yield* provider.updateSharedSettings((part) => part);
      expect(daemon.sharedWrites()).toBe(before);
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("a write waits for the revision of the last one, and says when it does not come", () =>
    Effect.gen(function* () {
      const { daemon, provider } = yield* registeredForAMinute();
      const share = (value: number) =>
        provider.updateSharedSettings((part) => ({ ...part, server: { ...part.server, value } }));
      daemon.stopSharedPushes();
      yield* share(1);
      const next = yield* Effect.forkChild(Effect.flip(share(2)));
      yield* TestClock.adjust("10 seconds");
      expect(yield* Fiber.join(next)).toMatchObject({
        message: expect.stringContaining("kitshn did not confirm the change before this one"),
      });
      expect(daemon.sharedWrites()).toBe(2);
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("does not show for 1.2 s, and calls in the middle wait for the new connection", () =>
    Effect.gen(function* () {
      const { daemon, connection, shown, machines } = yield* registeredForAMinute();
      yield* daemon.stop;
      yield* TestClock.adjust("600 millis");
      const listed = yield* Effect.forkChild(machines);
      const signed = yield* Effect.forkChild(
        connection.request({ type: "attest", subject: "thread-1" }),
      );
      yield* TestClock.adjust("600 millis");
      yield* daemon.start(answerWith("b", "c"));
      yield* TestClock.adjust("250 millis");

      expect(yield* Fiber.join(listed)).toEqual(["machine:place-b", "machine:place-c"]);
      expect(yield* Fiber.join(signed)).toMatchObject({ token: "signed" });
      // The end of the hold keeps what the new connection said.
      yield* TestClock.adjust("20 seconds");
      expect(shown).toEqual(SHOWN_WHILE_REGISTERED);
      expect(yield* connection.acceptedOrigins).toEqual(["https://t3-studio.example.com"]);
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("does not show when kitshn is slow or refuses first", () =>
    Effect.gen(function* () {
      const { daemon, shown, machines } = yield* registeredForAMinute();
      yield* daemon.stop;
      yield* TestClock.adjust("1200 millis");
      yield* daemon.start(Effect.delay(answerWith("b"), "8 seconds"));
      const slow = yield* Effect.forkChild(machines);
      yield* TestClock.adjust("8250 millis");
      expect(yield* Fiber.join(slow)).toEqual(["machine:place-b"]);

      yield* TestClock.adjust("1 minute");
      yield* daemon.start(Effect.succeed({ ok: false, error: "kitshn did not say yet" }));
      yield* daemon.close;
      const refused = yield* Effect.forkChild(machines);
      yield* TestClock.adjust("1 second");
      yield* daemon.start(answerWith("c"));
      yield* TestClock.adjust("250 millis");
      expect(yield* Fiber.join(refused)).toEqual(["machine:place-c"]);
      expect(shown).toEqual(SHOWN_WHILE_REGISTERED);
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("ends the access to a machine that the new list no longer has", () =>
    Effect.gen(function* () {
      const { daemon, connection, machines, callB } = yield* registeredForAMinute();
      yield* daemon.stop;
      yield* TestClock.adjust("600 millis");
      const call = yield* Effect.forkChild(callB);
      yield* daemon.start(answerWith("c"));
      yield* TestClock.adjust("250 millis");
      expect(yield* Fiber.join(call)).toMatchObject({ reason: "unknown_link" });
      expect(yield* machines).toEqual(["machine:place-c"]);

      // kitshn removes a machine just after the daemon answered `register`.
      const { data } = yield* answerWith("b", "c");
      yield* daemon.start(Effect.succeed({ ok: true, data, reached: [peerOf("c")] }));
      yield* daemon.close;
      yield* TestClock.adjust("1 second");
      expect(connection.peers()).toEqual([peerOf("c")]);
      expect(yield* machines).toEqual(["machine:place-c"]);
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("answers for a machine that T3 knows with the access of the new list", () =>
    Effect.gen(function* () {
      // The machine behind the link proxy of the daemon: it only says who it is.
      const folder = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped();
      const linkSocket = `${folder}/link.sock`;
      const server = NodeHttp.createServer((request, response) => {
        response.setHeader("Content-Type", "application/json");
        response.end(JSON.stringify(descriptorOf(`env-${request.url!.split("/")[1]}`, "Other")));
      });
      yield* Effect.acquireRelease(
        Effect.callback<void>((resume) => {
          server.listen(linkSocket, () => resume(Effect.void));
        }),
        () => Effect.sync(() => server.close()),
      );
      const reaches = (...peers: ReadonlyArray<KitshnConnection.Peer>) =>
        Effect.succeed({ ok: true as const, data: { ...TEST_REGISTERED, linkSocket, peers } });
      const envB = EnvironmentId.make("env-card-b");
      const { daemon, links } = yield* registeredForAMinute(
        reaches({ ...peerOf("b"), level: "use" }),
      );
      expect(Option.getOrThrow(yield* links.get(envB)).access).toBe("auto");

      const duringRestart = Effect.fn(function* (next: ReturnType<typeof reaches>) {
        yield* daemon.stop;
        const asked = yield* Effect.forkChild(links.get(envB), { startImmediately: true });
        yield* TestClock.adjust("600 millis");
        // Names are for display only, so they do not wait.
        expect(yield* links.names).toEqual([{ environmentId: envB, label: "b.example.com" }]);
        yield* daemon.start(next);
        yield* TestClock.adjust("1 second");
        return yield* Fiber.join(asked);
      });
      const raised = yield* duringRestart(reaches(peerOf("b")));
      expect(Option.getOrThrow(raised).access).toBe("full-access");
      expect(yield* duringRestart(reaches(peerOf("c")))).toEqual(Option.none());
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("gives up after 10 s for a daemon that stays away, and says why", () =>
    Effect.gen(function* () {
      const { daemon, provider, connection, shown, callB, breakDescriptor } =
        yield* registeredForAMinute();
      const before = daemon.connects();
      yield* daemon.stop;
      const call = yield* Effect.forkChild(callB);
      yield* TestClock.adjust("9900 millis");
      expect(shown).toEqual(SHOWN_WHILE_REGISTERED);
      expect(call.pollUnsafe()).toBeUndefined();
      // One try at once, then one each 250 ms: the socket refuses at once, and T3 does not spin.
      expect(daemon.connects() - before).toBe(40);

      yield* TestClock.adjust("350 millis");
      expect(yield* Fiber.join(call)).toMatchObject({
        reason: "unreachable",
        message: LINKS_UNKNOWN,
      });
      expect(shown).toEqual(new Set([...SHOWN_WHILE_REGISTERED, "connecting", null]));
      expect(yield* provider.linkSocket).toBeNull();
      expect(yield* connection.acceptedOrigins).toEqual([]);
      // Later calls do not wait, and the pauses are 5, 10 and 20 s.
      expect(yield* callB).toMatchObject({ message: LINKS_UNKNOWN });
      const after = daemon.connects();
      yield* TestClock.adjust("34 seconds");
      expect(daemon.connects() - after).toBe(2);

      // A bug on the way back does not end the provider either.
      breakDescriptor();
      yield* TestClock.adjust("20 seconds");
      const status = Option.getOrThrow(yield* Stream.runHead(provider.connection));
      expect(status.detail).toContain("descriptor bug");
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("registers once a second at most with a daemon that drops each connection", () =>
    Effect.gen(function* () {
      const { daemon, connection } = yield* registeredForAMinute();
      yield* connection.live.pipe(
        Stream.runForEach(() => Effect.delay(daemon.close, "1 milli")),
        Effect.forkScoped,
      );
      const before = daemon.connects();
      yield* TestClock.adjust("10 seconds");
      expect(daemon.connects() - before).toBe(10);
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );
});

describe("KitshnProvider reconnect", () => {
  it.live("comes back over the real socket of a restarted daemon, and a call waits for it", () =>
    Effect.gen(function* () {
      const answer = (line: FakeDaemonLine, reply: (message: object) => void) => {
        if (line.type === "register") {
          reply({ type: "reply", id: line.id, ok: true, data: TEST_REGISTERED });
          // Right behind the answer: this newer list wins.
          reply({ type: "reach-changed", peers: [peerOf("c")] });
          return true;
        }
        if (line.type !== "attest") return false;
        const data = { token: "signed", exp: 1, externalId: "thread" };
        reply({ type: "reply", id: line.id, ok: true, data });
        return true;
      };
      const first = yield* fakeDaemon();
      const { provider, connection } = yield* buildProvider({
        socket: first.path,
        blockBackgroundNetwork: false,
      });
      yield* Effect.forkScoped(provider.run);
      const lives = yield* connection.live.pipe(
        Stream.filter((live) => live !== null),
        Stream.take(2),
        Stream.runCollect,
        Effect.forkScoped,
      );
      yield* provider.connection.pipe(
        Stream.filter((status) => status.status === "registered"),
        Stream.runHead,
      );
      const statuses: Array<string> = [];
      yield* provider.connection.pipe(
        Stream.runForEach((status) => Effect.sync(() => statuses.push(status.status))),
        Effect.forkScoped,
      );

      const closed = yield* Deferred.make<void>();
      const socket = yield* Effect.promise(() => first.socket);
      socket.on("close", () => Deferred.doneUnsafe(closed, Effect.void));
      yield* first.stop;
      yield* Deferred.await(closed);
      yield* fakeDaemon(answer, { path: first.path });
      yield* Fiber.join(lives);
      expect(yield* connection.request({ type: "attest", subject: "thread-1" })).toMatchObject({
        token: "signed",
      });
      expect(connection.peers()).toEqual([peerOf("c")]);
      expect(new Set(statuses)).toEqual(new Set(["registered"]));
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
