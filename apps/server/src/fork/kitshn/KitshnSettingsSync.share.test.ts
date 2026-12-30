import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import type { MachineMapClientState } from "@t3tools/contracts/machineMapClient";
import type { ScopedSettingValues, SettingValues } from "@t3tools/contracts/machineMap";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as TestClock from "effect/testing/TestClock";

import * as ServerConfig from "../../config.ts";
import * as EnvironmentTheme from "../../environmentTheme.ts";
import * as ServerSettings from "../../serverSettings.ts";
import { SELF } from "../machineMap/MachineMap.testkit.ts";
import * as KitshnConnection from "./KitshnConnection.ts";
import { fixedKitshnGrants } from "./KitshnGrants.testkit.ts";
import * as KitshnGrants from "./KitshnGrants.ts";
import * as KitshnProvider from "./KitshnProvider.ts";
import * as KitshnSettingsSync from "./KitshnSettingsSync.ts";

type Answer =
  | "ok"
  | "refused"
  /** kitshn took the change, but its answer never came. */
  | "lost answer"
  /** The push of the change comes before the answer. */
  | "push first";

const part = (server: SettingValues = {}, client: SettingValues = {}): ScopedSettingValues => ({
  server,
  client,
});

/**
 * A stand-in for the shared part in kitshn, and one T3 machine that starts and stops. Nothing of
 * it reaches a daemon.
 */
const makeWorld = Effect.fn("test.makeWorld")(function* (first: ScopedSettingValues) {
  const settings = yield* ServerSettings.ServerSettingsService;
  const config = yield* ServerConfig.ServerConfig;
  const kitshn = { stored: first, answer: "ok" as Answer, held: false, revisions: 0 };
  const parts = yield* SubscriptionRef.make<KitshnProvider.KitshnSettingsParts>({});
  let connected = false;
  const push = Effect.suspend(() =>
    connected
      ? SubscriptionRef.set(parts, {
          machineId: SELF,
          settings: part(),
          sharedSettings: kitshn.stored,
        })
      : Effect.void,
  );
  const refuse = (message: string) =>
    Effect.fail(new KitshnConnection.KitshnRequestError({ message }));
  const provider = KitshnProvider.KitshnProvider.of({
    run: Effect.void,
    state: Stream.concat(
      Stream.make({
        machineId: SELF,
        appCardId: null,
        cardError: null,
        settings: null,
        sharedSettings: null,
        peers: [],
      }),
      Stream.never,
    ),
    settingsParts: SubscriptionRef.changes(parts),
    linkSocket: Effect.succeed(null),
    settled: Effect.void,
    connection: Stream.concat(
      Stream.make({ status: "registered" as const, detail: null }),
      Stream.never,
    ),
    updateSharedSettings: (update) =>
      Effect.gen(function* () {
        if (!connected || kitshn.answer === "refused") return yield* refuse("away");
        kitshn.stored = update(kitshn.stored);
        kitshn.revisions++;
        if (kitshn.answer === "lost answer") return yield* refuse("no answer in time");
        if (kitshn.answer === "push first") {
          yield* push;
          yield* settle;
        } else if (!kitshn.held) yield* push;
      }),
  });
  const build = KitshnSettingsSync.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.succeed(KitshnProvider.KitshnProvider, provider),
        Layer.succeed(KitshnGrants.KitshnGrants, fixedKitshnGrants(true)),
        EnvironmentTheme.layer,
      ),
    ),
  );
  let sync: KitshnSettingsSync.KitshnSettingsSync["Service"];
  let life: Scope.Closeable;
  let client: MachineMapClientState | null = null;
  const seen: Array<unknown> = [];
  const start = Effect.gen(function* () {
    life = yield* Scope.make();
    const context = yield* Layer.build(build).pipe(Scope.provide(life));
    sync = Context.get(context, KitshnSettingsSync.KitshnSettingsSync);
    yield* sync.run.pipe(Effect.forkIn(life));
    yield* sync.clientState.pipe(
      Stream.runForEach((state) =>
        Effect.sync(() => {
          client = state;
          seen.push(state.settings.client["chatWidth"]);
        }),
      ),
      Effect.forkIn(life),
    );
    yield* settle;
  });
  const save = (branchNamePrefix: string) => settings.updateSettings({ branchNamePrefix });
  return {
    kitshn,
    start,
    stop: Effect.suspend(() => Scope.close(life, Exit.void)).pipe(
      Effect.andThen(Effect.sync(() => (client = null))),
    ),
    connect: Effect.suspend(() => {
      connected = true;
      return SubscriptionRef.set(parts, {}).pipe(Effect.andThen(push), Effect.andThen(settle));
    }),
    disconnect: Effect.sync(() => (connected = false)),
    /** The card poll: the same parts again. */
    tick: SubscriptionRef.update(parts, (same) => same).pipe(Effect.andThen(settle)),
    /** Another machine shares a value, and its push arrives here when there is a connection. */
    otherMachine: (server: SettingValues) =>
      Effect.suspend(() => {
        kitshn.stored = part({ ...kitshn.stored.server, ...server }, kitshn.stored.client);
        return push;
      }).pipe(Effect.andThen(settle)),
    push: push.pipe(Effect.andThen(settle)),
    /** A save with "All environments". */
    saveForAll: (value: string) =>
      save(value).pipe(
        Effect.andThen(
          Effect.suspend(() =>
            sync.share({
              server: ["branchNamePrefix"],
              serverValues: { branchNamePrefix: value },
              client: {},
            }),
          ),
        ),
      ),
    saveHere: save,
    share: (input: Parameters<typeof sync.share>[0]) => Effect.suspend(() => sync.share(input)),
    settle,
    local: settings.getSettings.pipe(
      Effect.map((saved) => saved.branchNamePrefix),
      Effect.orDie,
    ),
    shared: () => kitshn.stored.server["branchNamePrefix"],
    unshared: () => client?.unshared,
    client: () => client?.settings.client,
    seen,
    waitingFile: `${config.stateDir}/kitshn-waiting-settings.json`,
  };
});

/** One second of the pause between two shares, and a moment for the real file writes. */
const step = TestClock.adjust("1 second").pipe(
  Effect.andThen(
    // oxlint-disable-next-line t3code/no-real-time-wait-in-tests, effecttsgo/global-timers -- the files are real, and an fsync ends at no moment that a caller of `share` sees
    Effect.promise(() => new Promise((resolve) => setTimeout(resolve, 10))),
  ),
);

/** Gives a wrong result the time to show. */
const settle = Effect.repeat(step, { times: 5 }).pipe(Effect.asVoid);

/** Waits for a result, because a busy machine can need long for a file. */
const eventually = Effect.fn("test.eventually")(function* <A>(
  read: () => A | Effect.Effect<A>,
  expected: A,
) {
  const now = Effect.suspend(() => {
    const value = read();
    return Effect.isEffect(value) ? value : Effect.succeed(value);
  });
  const value = yield* now.pipe(
    Effect.tap((value) => (Equal.equals(value, expected) ? Effect.void : step)),
    Effect.repeat({ until: (value) => Equal.equals(value, expected), times: 500 }),
  );
  expect(value).toEqual(expected);
});

const layer = () =>
  Layer.mergeAll(
    ServerSettings.layerTest(),
    ServerConfig.layerTest(process.cwd(), { prefix: "kitshn-share-" }).pipe(
      Layer.provideMerge(NodeServices.layer),
    ),
  );
const OLD = part({ branchNamePrefix: "old" });

describe("share", () => {
  it.effect.each(["ok", "push first"] as const)(
    "a later value for this machine stays here, and the others get the shared one (%s)",
    (answer) =>
      Effect.gen(function* () {
        const world = yield* makeWorld(OLD);
        yield* world.start;
        yield* world.connect;
        world.kitshn.answer = answer;
        yield* world.saveHere("all");
        yield* world.saveHere("mine");
        // The share of the first save arrives after the second save.
        yield* world.share({
          server: ["branchNamePrefix"],
          serverValues: { branchNamePrefix: "all" },
          client: {},
        });
        yield* world.settle;
        yield* eventually(world.shared, "all");
        yield* eventually(() => world.local, "mine");
        yield* world.tick;
        yield* eventually(() => world.local, "mine");
        // The same value from another machine later is a new change.
        yield* world.otherMachine({ branchNamePrefix: "theirs" });
        yield* world.otherMachine({ branchNamePrefix: "all" });
        yield* eventually(() => world.local, "all");
      }).pipe(Effect.provide(layer())),
  );

  it.effect("a push that comes much later than the answer changes nothing here", () =>
    Effect.gen(function* () {
      const world = yield* makeWorld(OLD);
      yield* world.start;
      yield* world.connect;
      world.kitshn.held = true;
      yield* world.saveForAll("all");
      yield* world.settle;
      yield* world.saveHere("mine");
      // The parts of before come again first.
      yield* world.tick;
      yield* world.push;
      yield* eventually(() => world.local, "mine");
      yield* eventually(world.unshared, undefined);
    }).pipe(Effect.provide(layer())),
  );

  it.effect("a share that kitshn refused goes again, and shows until then", () =>
    Effect.gen(function* () {
      const world = yield* makeWorld(OLD);
      yield* world.start;
      yield* world.connect;
      world.kitshn.answer = "refused";
      expect(yield* world.saveForAll("all")).toEqual({ shared: true });
      yield* world.settle;
      yield* eventually(world.shared, "old");
      yield* eventually(world.unshared, { server: ["branchNamePrefix"], client: [] });
      yield* world.tick;
      yield* eventually(() => world.local, "all");
      world.kitshn.answer = "ok";
      yield* world.tick;
      yield* eventually(world.shared, "all");
      yield* eventually(world.unshared, undefined);
      const { revisions } = world.kitshn;
      yield* world.tick;
      expect(world.kitshn.revisions).toBe(revisions);
    }).pipe(Effect.provide(layer())),
  );

  it.effect("a share without kitshn survives a restart and does not reset the local value", () =>
    Effect.gen(function* () {
      const world = yield* makeWorld(OLD);
      yield* world.start;
      yield* world.connect;
      yield* world.stop;
      yield* world.disconnect;

      yield* world.start;
      yield* world.saveForAll("first");
      yield* world.saveForAll("all");
      yield* world.settle;
      yield* world.stop;
      yield* world.start;
      yield* eventually(world.unshared, { server: ["branchNamePrefix"], client: [] });
      yield* world.connect;
      yield* eventually(world.shared, "all");
      yield* eventually(() => world.local, "all");
      yield* eventually(world.unshared, undefined);
      yield* world.stop;
      yield* world.start;
      yield* eventually(world.unshared, undefined);
    }).pipe(Effect.provide(layer())),
  );

  it.effect("a value that another machine shared meanwhile is not replaced", () =>
    Effect.gen(function* () {
      const world = yield* makeWorld(OLD);
      yield* world.start;
      yield* world.connect;
      yield* world.disconnect;
      yield* world.saveForAll("all");
      yield* world.settle;
      yield* eventually(world.unshared, { server: ["branchNamePrefix"], client: [] });
      yield* world.otherMachine({ branchNamePrefix: "theirs", terminalThreads: true });
      yield* world.connect;
      yield* world.tick;
      yield* eventually(world.shared, "theirs");
      yield* eventually(() => world.local, "theirs");
      yield* eventually(world.unshared, undefined);
    }).pipe(Effect.provide(layer())),
  );

  it.effect("a change that kitshn took without an answer is not mistaken for another machine", () =>
    Effect.gen(function* () {
      const world = yield* makeWorld(OLD);
      yield* world.start;
      yield* world.connect;
      world.kitshn.answer = "lost answer";
      yield* world.saveForAll("first");
      yield* world.settle;
      yield* eventually(world.shared, "first");
      yield* world.disconnect;
      yield* world.saveForAll("second");
      world.kitshn.answer = "ok";
      yield* world.connect;
      yield* eventually(world.shared, "second");
      yield* eventually(() => world.local, "second");
    }).pipe(Effect.provide(layer())),
  );

  it.effect("many quick saves give few revisions, with the last value", () =>
    Effect.gen(function* () {
      const world = yield* makeWorld(OLD);
      yield* world.start;
      yield* world.connect;
      world.kitshn.held = true;
      for (let step = 1; step <= 30; step++) yield* world.saveForAll(`step-${step}`);
      yield* world.settle;
      yield* world.push;
      yield* eventually(world.shared, "step-30");
      expect(world.kitshn.revisions).toBeLessThanOrEqual(3);
      yield* eventually(() => world.local, "step-30");
    }).pipe(Effect.provide(layer())),
  );

  it.effect("clients never see an older client value again while a share waits", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const world = yield* makeWorld(part({}, { chatWidth: "old" }));
      yield* world.start;
      yield* world.connect;
      world.kitshn.answer = "refused";
      const address = "https://search.example/?key=secret&q=%s";
      yield* world.share({
        server: [],
        client: { chatWidth: "wide", browserCustomSearchUrl: address },
      });
      yield* world.settle;
      expect(yield* fs.readFileString(world.waitingFile)).not.toContain("secret");
      world.kitshn.answer = "ok";
      world.kitshn.held = true;
      yield* world.tick;
      yield* world.push;
      expect(world.kitshn.stored.client).toEqual({
        chatWidth: "wide",
        browserCustomSearchUrl: address,
      });
      yield* eventually(world.client, world.kitshn.stored.client);
      const states = world.seen.slice(world.seen.indexOf("old"));
      expect(states.lastIndexOf("old")).toBeLessThan(states.indexOf("wide"));
    }).pipe(Effect.provide(layer())),
  );
});
