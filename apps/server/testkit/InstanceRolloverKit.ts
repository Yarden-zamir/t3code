import {
  InstanceRolloverGroupId,
  type InstanceRolloverSettings,
} from "@t3tools/contracts/forkInstanceRollover";
import {
  ProviderDriverKind,
  ProviderInstanceId,
  type ProviderInstanceConfigMap,
} from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import { CommandId, type RunId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2Command,
  OrchestrationV2ThreadProjection,
} from "@t3tools/contracts/orchestrationV2";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Result from "effect/Result";
import * as Stream from "effect/Stream";

import * as InstanceRolloverWorker from "../src/fork/InstanceRolloverWorker.ts";
import * as Orchestrator from "../src/orchestration-v2/Orchestrator.ts";
import * as ThreadManagement from "../src/orchestration-v2/ThreadManagementService.ts";
import * as UsageLimitRecoveryWorker from "../src/orchestration-v2/UsageLimitRecoveryWorker.ts";
import * as ProviderRegistry from "../src/provider/ProviderRegistry.ts";
import * as Scheduler from "../src/scheduling/Scheduler.ts";
import * as ServerSettings from "../src/serverSettings.ts";
import { Story, type Steps } from "./story/Story.ts";
import type { StoryExtension } from "./story/StoryExtension.ts";
import { type CommandBuilder, projectionOf } from "./story/ThreadCommands.ts";

export const FIRST = ProviderInstanceId.make("first");
export const SECOND = ProviderInstanceId.make("second");
export const THIRD = ProviderInstanceId.make("third");
export const MODEL = "test-model";
const GROUP = {
  id: InstanceRolloverGroupId.make("group"),
  name: "Work",
  instanceIds: [FIRST, SECOND],
};
const CLAUDE = ProviderDriverKind.make("claudeAgent");

/** A signed-in instance that offers `MODEL` and reports no limits, unless `overrides` say so. */
export const instanceSnapshot = (
  instanceId: ProviderInstanceId,
  overrides: Partial<ServerProvider> = {},
): ServerProvider => ({
  instanceId,
  driver: CLAUDE,
  enabled: true,
  installed: true,
  version: null,
  status: "ready",
  auth: { status: "authenticated" },
  checkedAt: "1970-01-01T00:00:00.000Z",
  models: [{ slug: MODEL, name: MODEL, isCustom: false, capabilities: null }],
  slashCommands: [],
  skills: [],
  ...overrides,
});

const instanceConfigs: ProviderInstanceConfigMap = Object.fromEntries(
  [FIRST, SECOND, THIRD].map((instanceId) => [instanceId, { driver: CLAUDE, enabled: true }]),
);

type Unsent<Command> = Command extends unknown ? Omit<Command, "commandId" | "threadId"> : never;
/** What a person does to a thread, from its present state. */
export type ThreadAction = (
  thread: OrchestrationV2ThreadProjection,
) => Unsent<OrchestrationV2Command>;
export type PersonAction = Partial<InstanceRolloverSettings> | ThreadAction;

export const latestRunId = (thread: OrchestrationV2ThreadProjection): RunId =>
  thread.runs.findLast((run) => run.status === "failed")!.id;

/**
 * A story server with the rollover worker, upstream's limit recovery and provider snapshots that a
 * story changes. `sweep` runs both workers, in the order that is worse for the switch.
 */
export function makeRolloverStory(options: {
  readonly name: string;
  readonly rollover?: Partial<InstanceRolloverSettings>;
  readonly autoResume?: boolean;
  readonly snooze?: boolean;
}) {
  const sweeps = new Map<string, Effect.Effect<void>>();
  let snapshots = [FIRST, SECOND, THIRD].map((instanceId) => instanceSnapshot(instanceId));
  const changes = Effect.runSync(PubSub.unbounded<ReadonlyArray<ServerProvider>>());
  let orchestrator: Orchestrator.OrchestratorV2["Service"] | undefined;
  let gateway: ThreadManagement.ThreadManagementService["Service"] | undefined;
  let commands = 0;
  let meanwhile: ((sent: number) => PersonAction) | undefined;
  let sent = 0;
  let refusals = 0;
  let updateSettings: ServerSettings.ServerSettingsService["Service"]["updateSettings"] | undefined;

  const registry = Layer.effect(
    ProviderRegistry.ProviderRegistry,
    Effect.map(ProviderRegistry.ProviderRegistry, (empty) =>
      ProviderRegistry.ProviderRegistry.of({
        ...empty,
        getProviders: Effect.sync(() => snapshots),
        streamChanges: Stream.fromPubSub(changes),
      }),
    ),
  ).pipe(Layer.provide(ProviderRegistry.layerEmpty));
  const commandOf = (threadId: ThreadId, command: ReturnType<ThreadAction>) =>
    ({
      ...command,
      commandId: CommandId.make(`person:${(commands += 1)}`),
      threadId,
    }) as OrchestrationV2Command;
  const act = Effect.fnUntraced(function* (threadId: ThreadId, action: PersonAction) {
    if (typeof action !== "function") return yield* updateSettings!({ instanceRollover: action });
    const thread = yield* orchestrator!.getThreadProjection(threadId);
    return yield* orchestrator!.dispatch(commandOf(threadId, action(thread)));
  }, Effect.orDie);
  const extension: StoryExtension = {
    settings: {
      providerInstances: instanceConfigs,
      instanceRollover: { enabled: true, groups: [GROUP], ...options.rollover },
      autoResumeLimitedThreads: options.autoResume ?? false,
      snoozeLimitedThreads: options.snooze ?? false,
    },
    services: registry,
    start: Effect.fn("InstanceRolloverKit.start")(function* (runtime) {
      updateSettings = (yield* ServerSettings.ServerSettingsService.pipe(
        Effect.provideContext(runtime),
      )).updateSettings;
      orchestrator = Context.get(runtime, Orchestrator.OrchestratorV2);
      const threads = Context.get(runtime, ThreadManagement.ThreadManagementService);
      gateway = threads;
      // A person can act between what a worker reads and what it sends.
      const interrupted = ThreadManagement.ThreadManagementService.of({
        ...threads,
        dispatch: (command) =>
          (meanwhile === undefined || !("threadId" in command)
            ? Effect.void
            : act(command.threadId, meanwhile((sent += 1)))
          ).pipe(
            Effect.andThen(
              refusals > 0 && (refusals -= 1) >= 0
                ? Effect.die("the server refuses")
                : threads.dispatch(command),
            ),
          ),
      });
      const scheduler = Scheduler.Scheduler.of({
        register: Effect.fnUntraced(function* (name, work) {
          const context = yield* Effect.context<Effect.Services<typeof work>>();
          sweeps.set(name, work.pipe(Effect.provideContext(context), Effect.orDie));
        }),
      });
      yield* Layer.build(
        Layer.merge(InstanceRolloverWorker.layer, UsageLimitRecoveryWorker.layer).pipe(
          Layer.provide(Layer.succeed(Scheduler.Scheduler, scheduler)),
          Layer.provide(registry),
          Layer.provide(
            Layer.succeedContext(
              Context.add(runtime, ThreadManagement.ThreadManagementService, interrupted),
            ),
          ),
        ),
      );
    }),
  };

  const runSweep = (name: string) => Effect.suspend(() => sweeps.get(name) ?? Effect.void);
  const sweep = Story.run(
    "sweep: limit recovery, then rollover",
    Effect.andThen(runSweep("usage-limit-recovery"), runSweep("instance-rollover")),
  );
  return {
    extension,
    /** One tick of both workers. */
    sweep,
    person: (threadId: ThreadId, label: string, action: ThreadAction): Steps =>
      Story.when({
        _tag: "CommandBuilder",
        label: `a person ${label}`,
        threadId,
        build: (context, id) =>
          projectionOf(context.orchestrator, id).pipe(
            Effect.map((thread) => commandOf(id, action(thread))),
          ),
      }),
    /**
     * `command` through the service that every client reaches, and not the orchestrator alone.
     * With `refused`, the server refuses it with this text, and `command` then runs on `FIRST`.
     */
    client: (command: CommandBuilder, how: { byAgent?: true; refused?: RegExp } = {}): Steps => {
      const inner = command as Extract<CommandBuilder, { peerId?: undefined }>;
      return Story.when({
        ...inner,
        build: Effect.fnUntraced(function* (ctx, threadId) {
          const asked = yield* inner.build(ctx, threadId);
          const built = (
            how.byAgent === true ? { ...asked, createdBy: "agent" } : asked
          ) as typeof asked;
          const sent = yield* Effect.result(gateway!.dispatch(built));
          if (how.refused === undefined) {
            // The story then sends the same command again, which only replays its receipt.
            return yield* Effect.as(Effect.orDie(Effect.fromResult(sent)), built);
          }
          const message = Result.isFailure(sent) ? sent.failure.message : "not refused";
          if (!how.refused.test(message)) return yield* Effect.die(message);
          return { ...built, modelSelection: { instanceId: FIRST, model: MODEL } } as typeof built;
        }),
      });
    },
    /** From here on, a person acts right before each command that a worker sends. */
    meanwhile: (label: string, action: (sent: number) => PersonAction) =>
      Story.run(
        `meanwhile a person: ${label}`,
        Effect.sync(() => {
          meanwhile = action;
        }),
      ),
    /** The server refuses the next commands of the workers, as for work in the background. */
    refuseNext: (count: number) =>
      Story.run(
        `the server refuses ${count} commands`,
        Effect.sync(() => {
          refusals = count;
        }),
      ),
    refusalsLeft: () => refusals,
    /** Two ticks of the rollover worker at the same time, as after a slow first one. */
    racingSweeps: Story.run(
      "two rollover sweeps at once",
      Effect.all([runSweep("instance-rollover"), runSweep("instance-rollover")], {
        concurrency: "unbounded",
        discard: true,
      }),
    ),
    providersReport: (...next: ReadonlyArray<ServerProvider>): Steps =>
      Story.run(
        `providers report ${next.map((entry) => entry.instanceId).join(", ")}`,
        Effect.suspend(() => {
          snapshots = snapshots.map(
            (entry) => next.find((other) => other.instanceId === entry.instanceId) ?? entry,
          );
          return PubSub.publish(changes, snapshots);
        }).pipe(Effect.asVoid),
      ),
    setRollover: (patch: Partial<InstanceRolloverSettings>): Steps =>
      Story.run(
        `settings: ${Object.keys(patch).join(", ")}`,
        Effect.suspend(() => updateSettings!({ instanceRollover: patch })).pipe(
          Effect.orDie,
          Effect.asVoid,
        ),
      ),
  };
}
