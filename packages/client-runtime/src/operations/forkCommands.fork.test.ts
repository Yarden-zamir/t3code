import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  THREAD_GUARD_UNSUPPORTED_CODE,
  THREAD_NOT_IDLE_CODE,
} from "@t3tools/contracts/forkOnlyIfIdle";
import {
  ORCHESTRATION_V2_WS_METHODS,
  OrchestrationV2DispatchCommandError,
  type OrchestrationV2Command,
} from "@t3tools/contracts/orchestrationV2";
import { describe, expect, it } from "@effect/vitest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";

import * as EnvironmentRegistry from "../connection/registry.ts";
import { AVAILABLE_CONNECTION_STATE, BearerConnectionTarget } from "../connection/model.ts";
import * as EnvironmentSupervisor from "../connection/supervisor.ts";
import type { RpcSession } from "../rpc/session.ts";
import { EnvironmentThreads } from "../state/environmentThreads.ts";
import { createThreadEnvironmentAtoms } from "../state/threadCommands.ts";
import { ThreadCommandQueue } from "../state/threadCommandQueue.ts";

const environmentId = EnvironmentId.make("remote");
const input = { threadId: ThreadId.make("thread") };

/** A machine with one session, or none, and an outbox that only writes down what it gets. */
const makeMachine = Effect.fn("TestForkCommands.makeMachine")(function* (options: {
  readonly connected?: boolean;
  readonly knowsGuard?: boolean;
  readonly answer?: Effect.Effect<
    { readonly sequence: number },
    OrchestrationV2DispatchCommandError
  >;
}) {
  const sent: OrchestrationV2Command[] = [];
  const kept: string[] = [];
  const session = {
    client: {
      [ORCHESTRATION_V2_WS_METHODS.dispatchCommand]: (command: OrchestrationV2Command) =>
        Effect.suspend(() => {
          sent.push(command);
          return options.answer ?? Effect.succeed({ sequence: 1 });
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
  const queue: Pick<ThreadCommandQueue["Service"], "serial" | "optimistic" | "queueWhenOffline"> = {
    serial: (_thread, effect) => effect,
    optimistic: (_thread, _update, effect) => effect,
    queueWhenOffline: (_thread, action) =>
      Effect.sync(() => {
        kept.push(action.type);
        return { sequence: 0 };
      }),
  };
  const registry = AtomRegistry.make();
  yield* Effect.addFinalizer(() => Effect.sync(() => registry.dispose()));
  const runtime = Atom.runtime(
    Layer.mergeAll(
      Layer.succeed(ThreadCommandQueue, queue as ThreadCommandQueue["Service"]),
      Layer.succeed(EnvironmentRegistry.EnvironmentRegistry, {
        run: (_id, effect) =>
          Effect.provideService(effect, EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
      } as EnvironmentRegistry.EnvironmentRegistry["Service"]),
      Layer.succeed(
        SecureRandom.SecureRandom,
        SecureRandom.make((size) => new Uint8Array(size)),
      ),
      Layer.succeed(EnvironmentThreads, {} as EnvironmentThreads["Service"]),
    ),
  );
  const commands = createThreadEnvironmentAtoms(
    runtime,
    () => Atom.make(null),
    () => Atom.make(undefined),
  );
  const run = (name: "settle" | "archive", onlyIfIdle?: boolean) =>
    Effect.exit(commands[name].run(registry, { environmentId, input: { ...input, onlyIfIdle } }));
  return { sent, kept, run };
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
      expect([machine.sent, machine.kept]).toEqual([[], []]);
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
    yield* machine.run("settle");
    expect(machine.kept).toEqual(["settle"]);
  }).pipe(Effect.scoped),
);
