import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  THREAD_GUARD_UNSUPPORTED_CODE,
  THREAD_NOT_IDLE_CODE,
  THREAD_OUTCOME_UNKNOWN_CODE,
} from "@t3tools/contracts/forkOnlyIfIdle";
import {
  ORCHESTRATION_V2_WS_METHODS,
  OrchestrationV2DispatchCommandError,
  type OrchestrationV2Command,
  type OrchestrationV2ShellSnapshot,
} from "@t3tools/contracts/orchestrationV2";
import { describe, expect, it } from "@effect/vitest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as TestClock from "effect/testing/TestClock";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";

import * as EnvironmentRegistry from "../connection/registry.ts";
import { AVAILABLE_CONNECTION_STATE, BearerConnectionTarget } from "../connection/model.ts";
import * as EnvironmentSupervisor from "../connection/supervisor.ts";
import type { RpcSession } from "../rpc/session.ts";
import { EnvironmentThreads } from "../state/environmentThreads.ts";
import { isAtomCommandOutcomeUnknown } from "../state/runtime.ts";
import { createThreadEnvironmentAtoms } from "../state/threadCommands.ts";
import { boundAnswer } from "./forkCommands.ts";
import * as ThreadCommandQueue from "../state/threadCommandQueue.ts";
import * as EnvironmentShells from "../state/environmentShells.ts";
import {
  makeThreadTriageOutboxStore,
  ThreadTriageOutboxStore,
} from "../platform/threadTriageOutboxStore.ts";

const environmentId = EnvironmentId.make("remote");
const input = { threadId: ThreadId.make("thread") };

const SNAPSHOT = {
  snapshotSequence: 1,
  schemaVersion: 2,
  archivedThreads: [],
  projects: [],
  threads: [
    {
      id: input.threadId,
      projectId: "project",
      title: "Remote thread",
      status: "idle",
      latestRunId: null,
      itemCount: 0,
      pendingRuntimeRequest: null,
      createdAt: DateTime.makeUnsafe(0),
      updatedAt: DateTime.makeUnsafe(0),
      archivedAt: null,
      settledOverride: null,
      settledAt: null,
      pullRequests: [],
      latestUserMessageAt: null,
      hasActionableProposedPlan: false,
    },
  ],
} as unknown as OrchestrationV2ShellSnapshot;

/** A machine with one session, or none, behind the real queue and outbox of the client. */
const makeMachine = Effect.fn("TestForkCommands.makeMachine")(function* (options: {
  readonly connected?: boolean;
  readonly knowsGuard?: boolean;
  readonly answer?: Effect.Effect<
    { readonly sequence: number },
    OrchestrationV2DispatchCommandError
  >;
}) {
  const sent: OrchestrationV2Command[] = [];
  const asked = yield* Deferred.make<void>();
  const session = {
    client: {
      [ORCHESTRATION_V2_WS_METHODS.dispatchCommand]: (command: OrchestrationV2Command) =>
        Effect.suspend(() => {
          sent.push(command);
          Deferred.doneUnsafe(asked, Effect.void);
          // Only the first command meets the trouble of a test.
          return (
            (sent.length === 1 ? options.answer : undefined) ?? Effect.succeed({ sequence: 1 })
          );
        }),
    },
    initialConfig: Effect.succeed({
      environment: { capabilities: options.knowsGuard === false ? {} : { threadOnlyIfIdle: true } },
    }),
  } as unknown as RpcSession;
  const supervisor = EnvironmentSupervisor.EnvironmentSupervisor.of({
    target: new BearerConnectionTarget({ environmentId, label: "Remote", connectionId: "remote" }),
    state: yield* SubscriptionRef.make({ ...AVAILABLE_CONNECTION_STATE, desired: true }),
    session: yield* SubscriptionRef.make(
      options.connected === false ? Option.none() : Option.some(session),
    ),
  } as EnvironmentSupervisor.EnvironmentSupervisor["Service"]);
  let stored: string | null = null;
  const outbox = makeThreadTriageOutboxStore((next) =>
    Effect.sync(() => {
      stored = next(stored) ?? stored;
    }),
  );
  const shell = {
    ...EnvironmentShells.EMPTY_SHELL_STATE,
    snapshot: Option.some(SNAPSHOT),
    status: options.connected === false ? ("cached" as const) : ("live" as const),
  };
  const registry = AtomRegistry.make();
  yield* Effect.addFinalizer(() => Effect.sync(() => registry.dispose()));
  const runtime = Atom.runtime(
    ThreadCommandQueue.layer.pipe(
      Layer.provideMerge(
        Layer.mergeAll(
          Layer.succeed(EnvironmentShells.EnvironmentShells, {
            changes: () => Stream.concat(Stream.succeed(shell), Stream.never),
          }),
          Layer.succeed(ThreadTriageOutboxStore, outbox),
          Layer.succeed(EnvironmentRegistry.EnvironmentRegistry, {
            run: (_id, effect) =>
              Effect.provideService(
                effect,
                EnvironmentSupervisor.EnvironmentSupervisor,
                supervisor,
              ),
          } as EnvironmentRegistry.EnvironmentRegistry["Service"]),
          Layer.succeed(
            SecureRandom.SecureRandom,
            SecureRandom.make((size) => new Uint8Array(size)),
          ),
          Layer.succeed(EnvironmentThreads, {} as EnvironmentThreads["Service"]),
        ),
      ),
    ),
  );
  const commands = createThreadEnvironmentAtoms(
    runtime,
    () => Atom.make<OrchestrationV2ShellSnapshot | null>(SNAPSHOT),
    () => Atom.make(undefined),
  );
  const shownAtom = commands.snapshotAtom(environmentId);
  registry.mount(shownAtom);
  const run = (name: "settle" | "archive" | "snooze", onlyIfIdle?: boolean) =>
    Effect.exit(
      name === "snooze"
        ? commands.snooze.run(registry, {
            environmentId,
            input: { ...input, snoozedUntil: "2099-01-01T00:00:00.000Z" },
          })
        : commands[name].run(registry, { environmentId, input: { ...input, onlyIfIdle } }),
    );
  return {
    sent,
    asked: Deferred.await(asked),
    rewind: Effect.exit(
      commands.revertCheckpoint.run(registry, {
        environmentId,
        input: { ...input, checkpointId: "checkpoint", scopeId: "scope" },
      }),
    ),
    pin: Effect.exit(
      commands.pin.run(registry, { environmentId, input: { ...input, orderKey: "a" } }),
    ),
    run,
    kept: outbox
      .update((entries) => entries)
      .pipe(Effect.map((entries) => entries.map(({ action }) => action.type))),
    isSettled: () => registry.get(shownAtom)?.threads[0]?.settledOverride === "settled",
  };
});

const failureOf = (exit: Exit.Exit<unknown, unknown>) =>
  Exit.isFailure(exit) ? Option.getOrNull(Exit.findErrorOption(exit)) : null;

describe.each(["settle", "archive"] as const)("%s with onlyIfIdle", (name) => {
  it.effect("fails at once without a connection, and waits nowhere to go out later", () =>
    Effect.gen(function* () {
      const machine = yield* makeMachine({ connected: false });
      const exit = yield* machine.run(name, true);
      expect(failureOf(exit)).toMatchObject({ _tag: "EnvironmentRpcUnavailableError" });
      expect(failureOf(exit)).not.toMatchObject({ outcomeUnknown: true });
      expect([machine.sent, yield* machine.kept]).toEqual([[], []]);
    }).pipe(Effect.scoped),
  );

  it.effect("sends nothing to a server that would drop the field", () =>
    Effect.gen(function* () {
      const machine = yield* makeMachine({ knowsGuard: false });
      const exit = yield* machine.run(name, true);
      expect(failureOf(exit)).toMatchObject({ code: THREAD_GUARD_UNSUPPORTED_CODE });
      expect(machine.sent).toEqual([]);
    }).pipe(Effect.scoped),
  );

  it.effect("sends the field, and says when nobody knows the outcome", () =>
    Effect.gen(function* () {
      const machine = yield* makeMachine({ answer: Effect.interrupt });
      const exit = yield* machine.run(name, true);
      expect(machine.sent).toMatchObject([{ type: `thread.${name}`, onlyIfIdle: true }]);
      expect(failureOf(exit)).toMatchObject({ outcomeUnknown: true });
    }).pipe(Effect.scoped),
  );

  it.effect("passes on the refusal of the server", () =>
    Effect.gen(function* () {
      const refusal = new OrchestrationV2DispatchCommandError({
        commandId: "command" as never,
        commandType: `thread.${name}`,
        message: "busy",
        code: THREAD_NOT_IDLE_CODE,
      });
      const machine = yield* makeMachine({ answer: Effect.fail(refusal) });
      expect(failureOf(yield* machine.run(name, true))).toMatchObject({
        code: THREAD_NOT_IDLE_CODE,
      });
    }).pipe(Effect.scoped),
  );
});

it.effect("a settle of one thread still waits for its machine", () =>
  Effect.gen(function* () {
    const machine = yield* makeMachine({ connected: false });
    expect(Exit.isSuccess(yield* machine.run("settle"))).toBe(true);
    expect(yield* machine.kept).toEqual(["settle"]);
  }).pipe(Effect.scoped),
);

it.effect.each([true, undefined])(
  "ends the wait for a silent server, and keeps nothing to send again (guarded: %s)",
  (onlyIfIdle) =>
    Effect.gen(function* () {
      const machine = yield* makeMachine({ answer: Effect.never });
      const settle = yield* Effect.forkChild(machine.run("settle", onlyIfIdle), {
        startImmediately: true,
      });
      yield* machine.asked;
      expect([machine.sent.length, machine.isSettled()]).toEqual([1, true]);
      // The next change of the thread waits behind it.
      const snooze = yield* Effect.forkChild(machine.run("snooze"), { startImmediately: true });
      expect(machine.sent).toHaveLength(1);
      yield* TestClock.adjust("60 seconds");
      expect(failureOf(yield* Fiber.join(settle))).toMatchObject({
        code: THREAD_OUTCOME_UNKNOWN_CODE,
      });
      expect(Exit.isSuccess(yield* Fiber.join(snooze))).toBe(true);
      expect(machine.sent.map(({ type }) => type)).toEqual(["thread.settle", "thread.snooze"]);
      expect([machine.isSettled(), yield* machine.kept]).toEqual([false, []]);
    }).pipe(Effect.scoped),
);

it.effect("ends the wait for a pin too, which an Undo can send", () =>
  Effect.gen(function* () {
    const machine = yield* makeMachine({ answer: Effect.never });
    const pin = yield* Effect.forkChild(machine.pin, { startImmediately: true });
    yield* machine.asked;
    const snooze = yield* Effect.forkChild(machine.run("snooze"), { startImmediately: true });
    yield* TestClock.adjust("60 seconds");
    expect(failureOf(yield* Fiber.join(pin))).toMatchObject({ code: THREAD_OUTCOME_UNKNOWN_CODE });
    expect(Exit.isSuccess(yield* Fiber.join(snooze))).toBe(true);
  }).pipe(Effect.scoped),
);

it("bounds only what a click changes about the place of a thread, and its Undo", () => {
  const never = Effect.never;
  const bounded = (type: string) =>
    boundAnswer(never, { type } as OrchestrationV2Command) !== never;
  const placement = ["archive", "unarchive", "settle", "unsettle", "snooze", "unsnooze", "pin"];
  const others = ["checkpoint.rollback", "message.dispatch", "thread.delete", "thread.stop"];
  expect(
    [
      ...placement.map((name) => `thread.${name}`),
      "thread.unpin",
      "thread.pin.reorder",
      "thread.active.reorder",
    ].filter((type) => !bounded(type)),
  ).toEqual([]);
  expect(others.filter(bounded)).toEqual([]);
});

// The composer gets the text and the attachments back only when the rewind succeeds.
it.effect("a rewind still succeeds when its answer takes longer than a minute", () =>
  Effect.gen(function* () {
    const machine = yield* makeMachine({
      answer: Effect.succeed({ sequence: 1 }).pipe(Effect.delay("90 seconds")),
    });
    const rewind = yield* Effect.forkChild(machine.rewind, { startImmediately: true });
    yield* machine.asked;
    yield* TestClock.adjust("90 seconds");
    expect(Exit.isSuccess(yield* Fiber.join(rewind))).toBe(true);
  }).pipe(Effect.scoped),
);

it.effect("the shared test for an unknown outcome knows a change without an answer", () =>
  Effect.gen(function* () {
    const machine = yield* makeMachine({ answer: Effect.never });
    const pin = yield* Effect.forkChild(machine.pin, { startImmediately: true });
    yield* machine.asked;
    yield* TestClock.adjust("60 seconds");
    const exit = yield* Fiber.join(pin);
    expect(isAtomCommandOutcomeUnknown(AsyncResult.fromExit(exit))).toBe(true);
  }).pipe(Effect.scoped),
);
