import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import type { ServerProviderUpdateState } from "@t3tools/contracts/server";
import { describe, expect, it } from "@effect/vitest";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Queue from "effect/Queue";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import * as TestClock from "effect/testing/TestClock";

import * as EnvironmentServers from "../src/state/environmentServers.ts";
import { createServerEnvironmentAtoms } from "../src/state/server.ts";
import { createEnvironmentSessionAtoms } from "../src/state/session.ts";
import {
  type ClientStoryStepError,
  atomRegistry,
  awaitAtom,
  makeAtomRuntime,
  reconnectHost,
} from "../testkit/story/Runner.ts";
import * as Story from "../testkit/story/Story.ts";

const at = (minute: number) => `2026-12-20T10:0${minute}:00.000Z`;
const updateState = (
  status: ServerProviderUpdateState["status"],
  startedAt: string,
  finishedAt: string | null,
  message: string | null = null,
): ServerProviderUpdateState => ({ status, startedAt, finishedAt, message, output: null });
const codex = (state?: ServerProviderUpdateState) => [
  Story.Server.provider("codex", "codex", state === undefined ? {} : { updateState: state }),
];

/** What clients show as "interrupted". */
const isInterrupted = (exit: Exit.Exit<unknown, unknown>) =>
  Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause);

const expectUnknown = (exit: Exit.Exit<unknown, unknown>) => {
  expect(Exit.isFailure(exit) && Cause.squash(exit.cause)).toMatchObject({ outcomeUnknown: true });
};

const OLD_SUCCESS = updateState("succeeded", at(1), at(2));
const RUNNING = updateState("running", at(4), null, "Running npm install");

/** One update whose reply never comes, on the real session and supervisor. */
const updateStory = (
  name: string,
  body: (context: {
    /** The provider as the server knows it, for the next snapshot. */
    readonly setProviders: (state?: ServerProviderUpdateState) => void;
    readonly publish: (state?: ServerProviderUpdateState) => void;
    readonly awaitClientSees: (status: ServerProviderUpdateState["status"]) => Effect.Effect<void>;
    readonly awaitClientSeesFinish: (finishedAt: string) => Effect.Effect<void>;
    readonly stayAway: () => void;
    /** Replaces the supervisor while the cache holds `state`, as an edited connection does. */
    readonly replaceConnection: (
      state: ServerProviderUpdateState,
    ) => Effect.Effect<void, ClientStoryStepError, Scope.Scope>;
    readonly removeEnvironment: Effect.Effect<void>;
    readonly drop: Effect.Effect<void, ClientStoryStepError>;
    readonly reconnect: Effect.Effect<void, ClientStoryStepError>;
    readonly awaitWait: (seconds: number) => Effect.Effect<void>;
    readonly interrupt: Effect.Effect<void>;
    readonly result: Effect.Effect<Exit.Exit<unknown, unknown>>;
    readonly settled: () => boolean;
  }) => Effect.Effect<void, ClientStoryStepError, Scope.Scope>,
  before: ServerProviderUpdateState = OLD_SUCCESS,
) => {
  const host = Story.Server.host(`env-provider-update-${name}`, {
    label: "Build box",
    serverConfig: { providers: codex(before) },
  });
  return Story.make({ name, hosts: [host] })(
    Story.Client.registerBearer(host),
    Story.Client.awaitConnected(host),
    Story.do("update a provider and lose the reply", (state) =>
      Effect.gen(function* () {
        const server = state.host(host);
        const requests = yield* Queue.unbounded<void>();
        server.setRpcHandler(WS_METHODS.serverUpdateProvider, () =>
          Queue.offer(requests, undefined),
        );
        // Reports each sleep as it starts, so a test moves the clock only once the wait is on it.
        const clock = yield* Clock.Clock;
        const sleeps = yield* Queue.unbounded<number>();
        const reportingClock: Clock.Clock = Object.assign(Object.create(clock), {
          sleep: (duration: Duration.Duration) =>
            Effect.andThen(
              Queue.offer(sleeps, Duration.toSeconds(duration)),
              clock.sleep(duration),
            ),
        });
        const runtime = yield* makeAtomRuntime(state, EnvironmentServers.layer({})).pipe(
          Effect.provideService(Clock.Clock, reportingClock),
        );
        const { initialConfigValueAtom } = createEnvironmentSessionAtoms(runtime);
        const atoms = createServerEnvironmentAtoms(runtime, { initialConfigValueAtom });
        const registry = yield* atomRegistry();
        const config = atoms.configValueAtom(host.environmentId);
        yield* AtomRegistry.mount(registry, config);
        yield* awaitAtom(registry, config, (value) => value !== null);

        const running = yield* atoms.updateProvider
          .run(registry, {
            environmentId: host.environmentId,
            input: { provider: ProviderDriverKind.make("codex") },
          })
          .pipe(Effect.forkScoped);
        yield* Queue.take(requests);

        const setProviders = (next?: ServerProviderUpdateState) => {
          server.serverConfig = { ...server.serverConfig, providers: codex(next) };
        };
        yield* body({
          setProviders,
          removeEnvironment: state.registry().remove(host.environmentId).pipe(Effect.orDie),
          publish: (next) => {
            setProviders(next);
            server.pushServerConfig({
              version: 1,
              type: "providerStatuses",
              payload: { providers: codex(next) },
            });
          },
          awaitClientSees: (status) =>
            awaitAtom(
              registry,
              config,
              (value) => value?.providers[0]?.updateState?.status === status,
            ).pipe(Effect.asVoid),
          awaitClientSeesFinish: (finishedAt) =>
            awaitAtom(
              registry,
              config,
              (value) => value?.providers[0]?.updateState?.finishedAt === finishedAt,
            ).pipe(Effect.asVoid),
          stayAway: () => {
            server.endpointBehavior().failSocketOpen = true;
          },
          replaceConnection: (cached) => {
            const cache = state.storage.serverConfigCache;
            cache.set(host.environmentId, { ...server.serverConfig, providers: codex(cached) });
            // The closing config state saves what it last held.
            cache.set = () => cache;
            return Story.Client.registerBearer(host, { label: "Renamed box" }).run(state);
          },
          drop: Effect.sync(() => server.dropSockets({ code: 1006 })).pipe(
            Effect.andThen(
              state.awaitState(host.environmentId, ({ phase }) => phase !== "connected"),
            ),
            Effect.asVoid,
          ),
          reconnect: reconnectHost(state, host),
          awaitWait: (seconds) =>
            Stream.fromQueue(sleeps).pipe(
              Stream.filter((started) => started === seconds),
              Stream.runHead,
              // An update that settled too early fails the test on its result, not on a timeout.
              Effect.raceFirst(Fiber.await(running)),
              Effect.asVoid,
            ),
          interrupt: Fiber.interrupt(running),
          result: Fiber.await(running),
          settled: () => running.pollUnsafe() !== undefined,
        });
        // The server got one update, whatever happened to the connection.
        expect(yield* Queue.size(requests)).toBe(0);
      }),
    ),
  );
};

describe("Provider update over a lost connection", () => {
  it.effect("reports the result the server publishes after the reconnect", () =>
    updateStory("succeeds", (update) =>
      Effect.gen(function* () {
        update.setProviders(RUNNING);
        yield* update.reconnect;
        yield* update.awaitClientSees("running");
        expect(update.settled()).toBe(false);
        update.publish(updateState("succeeded", at(4), at(5)));
        const result = yield* update.result;
        expect(result).toMatchObject({
          _tag: "Success",
          value: { providers: [{ updateState: { status: "succeeded", finishedAt: at(5) } }] },
        });
      }),
    ),
  );

  it.effect("reports a failure that the server recorded while the client was away", () =>
    updateStory("fails", (update) =>
      Effect.gen(function* () {
        update.setProviders(updateState("failed", at(4), at(5), "npm ran out of disk space"));
        yield* update.reconnect;
        expect(yield* update.result).toMatchObject({
          _tag: "Success",
          value: {
            providers: [
              { updateState: { status: "failed", message: "npm ran out of disk space" } },
            ],
          },
        });
      }),
    ),
  );

  it.effect("never takes the result of an earlier update for this one", () =>
    updateStory("old-result", (update) =>
      Effect.gen(function* () {
        yield* update.reconnect;
        yield* update.awaitClientSees("succeeded");
        yield* update.awaitWait(15);
        yield* TestClock.adjust("15 seconds");
        const result = yield* update.result;
        if (result._tag !== "Failure") throw new Error("An earlier result settled the update.");
        expect(isInterrupted(result)).toBe(false);
        expect(Cause.squash(result.cause)).toMatchObject({
          outcomeUnknown: true,
          message:
            "The connection to Build box was lost during the update, and its result is unknown. Check the provider version before you update again.",
        });
      }),
    ),
  );

  it.effect("never takes the result of an update that was queued before this one", () =>
    updateStory(
      "queued-before",
      (update) =>
        Effect.gen(function* () {
          update.setProviders(updateState("succeeded", at(4), at(5)));
          yield* update.reconnect;
          yield* update.awaitWait(15);
          yield* TestClock.adjust("15 seconds");
          expectUnknown(yield* update.result);
        }),
      { ...RUNNING, status: "queued", startedAt: null },
    ),
  );

  it.effect("never takes the result of an update that replaced this one", () =>
    updateStory("replaced", (update) =>
      Effect.gen(function* () {
        update.publish(RUNNING);
        yield* update.awaitClientSees("running");
        update.setProviders(updateState("succeeded", at(6), at(7)));
        yield* update.reconnect;
        yield* update.awaitWait(15);
        yield* TestClock.adjust("15 seconds");
        expectUnknown(yield* update.result);
      }),
    ),
  );

  it.effect("never takes a cached result while the server is away", () =>
    updateStory("cached", (update) =>
      Effect.gen(function* () {
        update.stayAway();
        yield* update.drop;
        yield* update.awaitWait(120);
        yield* update.replaceConnection(updateState("succeeded", at(0), at(0)));
        yield* update.awaitClientSeesFinish(at(0));
        yield* TestClock.adjust("2 minutes");
        expectUnknown(yield* update.result);
      }),
    ),
  );

  it.effect("gives up when the server restarted and forgot the update", () =>
    updateStory("restarted", (update) =>
      Effect.gen(function* () {
        update.publish(RUNNING);
        yield* update.awaitClientSees("running");
        update.setProviders(undefined);
        yield* update.reconnect;
        yield* update.awaitWait(15);
        yield* TestClock.adjust("15 seconds");
        const result = yield* update.result;
        expect(result._tag).toBe("Failure");
        expect(isInterrupted(result)).toBe(false);
      }),
    ),
  );

  it.effect("gives up when the server stays away", () =>
    updateStory("offline", (update) =>
      Effect.gen(function* () {
        update.publish(RUNNING);
        yield* update.awaitClientSees("running");
        update.stayAway();
        yield* update.drop;
        yield* update.awaitWait(120);
        yield* TestClock.adjust("2 minutes");
        expect(isInterrupted(yield* update.result)).toBe(false);
      }),
    ),
  );

  it.effect("gives up when the user removes the environment during the update", () =>
    updateStory("removed", (update) =>
      Effect.gen(function* () {
        yield* update.removeEnvironment;
        yield* update.awaitWait(120);
        yield* TestClock.adjust("2 minutes");
        expectUnknown(yield* update.result);
      }),
    ),
  );

  it.effect.each([{ lost: false }, { lost: true }])(
    "stays an interrupt when the user stops waiting (connection lost: $lost)",
    ({ lost }) =>
      updateStory(`interrupted-${lost}`, (update) =>
        Effect.gen(function* () {
          if (lost) {
            yield* update.drop;
            yield* update.awaitWait(120);
          }
          yield* update.interrupt;
          expect(isInterrupted(yield* update.result)).toBe(true);
        }),
      ),
  );
});
