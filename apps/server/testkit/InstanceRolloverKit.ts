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
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Stream from "effect/Stream";

import * as InstanceRolloverWorker from "../src/fork/InstanceRolloverWorker.ts";
import * as UsageLimitRecoveryWorker from "../src/orchestration-v2/UsageLimitRecoveryWorker.ts";
import * as ProviderRegistry from "../src/provider/ProviderRegistry.ts";
import * as Scheduler from "../src/scheduling/Scheduler.ts";
import * as ServerSettings from "../src/serverSettings.ts";
import { Story, type Steps } from "./story/Story.ts";
import type { StoryExtension } from "./story/StoryExtension.ts";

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
          Layer.provide(Layer.succeedContext(runtime)),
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
