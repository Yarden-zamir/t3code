import { assert, it } from "@effect/vitest";
import {
  MessageId,
  ProjectId,
  RunId,
  ScheduledTaskId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import { InstanceRolloverGroupId } from "@t3tools/contracts/forkInstanceRollover";
import type { OrchestrationV2Run } from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import { instanceSnapshot } from "../../testkit/InstanceRolloverKit.ts";
import {
  makeThread,
  runEvent,
  threadCreatedEvent,
  turnItemUpdatedEvent,
} from "../../testkit/PersistenceFixtures.ts";
import { makeScheduledTaskDepsLayer } from "../../testkit/ScheduledTaskHarness.ts";
import * as InstanceRollover from "../fork/InstanceRollover.ts";
import { ROLLOVER_MESSAGE_PREFIX } from "../fork/instanceRolloverRule.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as ScheduledTaskService from "./ScheduledTaskService.ts";

const first = ProviderInstanceId.make("codex");
const second = ProviderInstanceId.make("codex_second");
const driver = ProviderDriverKind.make("codex");
const modelSelection = { instanceId: first, model: "gpt-5.4" };

// The harness builds its own for the Orchestrator, with no providers.
const layerRollover = (whenAsked: Effect.Effect<void>) =>
  Layer.fresh(InstanceRollover.layer).pipe(
    Layer.provide(ProjectionStore.layer),
    Layer.provide(
      Layer.effect(
        ServerSettings.ServerSettingsService,
        Effect.map(ServerSettings.ServerSettingsService, (settings) =>
          ServerSettings.ServerSettingsService.of({
            ...settings,
            getSettings: Effect.andThen(whenAsked, settings.getSettings),
          }),
        ),
      ),
    ),
    Layer.provide(
      Layer.effect(
        ProviderRegistry.ProviderRegistry,
        Effect.map(ProviderRegistry.ProviderRegistry, (empty) =>
          ProviderRegistry.ProviderRegistry.of({
            ...empty,
            getProviders: Effect.succeed([
              instanceSnapshot(first, { driver }),
              instanceSnapshot(second, {
                driver,
                models: [{ slug: "gpt-5.4", name: "GPT-5.4", isCustom: false, capabilities: null }],
              }),
            ]),
          }),
        ),
      ).pipe(Layer.provide(ProviderRegistry.layerEmpty)),
    ),
  );

it.effect.each([
  ["continues later", "Second instance failed"],
  // The watch of the task read the first run, and the second one is there when it asks about it.
  ["continues at that moment", "Second instance failed"],
  ["continues before the setting goes off", "Second instance failed"],
  ["is resumed by hand with the setting off", "Usage limit reached"],
  ["does not continue", "Usage limit reached"],
  // The task's prompt joined a turn that another message had started.
  ["was a joined turn and does not continue", "Usage limit reached"],
  ["was a joined turn and continues later", "Second instance failed"],
] as const)(
  "the first failure that a task shows when its limited run %s is: %s",
  ([outcome, expected]) =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.parse("2026-11-01T07:00:00.000Z"));
      const sql = yield* SqlClient.SqlClient;
      const layerSql = Layer.succeed(SqlClient.SqlClient, sql);
      const projectId = ProjectId.make("project:test");
      const threadId = ThreadId.make("thread:rollover");
      let whenAsked: Effect.Effect<void> = Effect.void;
      yield* Effect.gen(function* () {
        const eventSink = yield* EventSink.EventSinkV2;
        const threads = yield* ThreadManagementService.ThreadManagementService;
        const service = yield* ScheduledTaskService.ScheduledTaskService;
        const settings = yield* ServerSettings.ServerSettingsService;
        yield* settings.updateSettings({
          providerInstances: { [first]: { driver }, [second]: { driver } },
          instanceRollover: {
            enabled: expected !== "Usage limit reached",
            groups: [
              {
                id: InstanceRolloverGroupId.make("group"),
                name: "Work",
                instanceIds: [first, second],
              },
            ],
          },
        });
        const dueAfterRestart = InstanceRollover.InstanceRollover.pipe(
          Effect.flatMap((rollover) => rollover.due),
          Effect.provide(layerRollover(Effect.void)),
        );
        const createdAt = yield* DateTime.now;
        yield* eventSink.write({
          events: [
            threadCreatedEvent(
              "event:rollover:thread",
              makeThread(threadId, createdAt, {
                projectId,
                providerInstanceId: first,
                modelSelection,
              }),
              createdAt,
            ),
          ],
        });
        const { task } = yield* service.upsert({
          id: ScheduledTaskId.make("task:rollover"),
          title: "Report",
          prompt: "Write the report",
          enabled: true,
          schedule: { type: "interval", everyMs: 24 * 60 * 60_000 },
          projectId,
          threadId,
          workspaceStrategy: { type: "root" },
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
        });
        const firstFailure = yield* service.subscribeList().pipe(
          Stream.map(({ tasks }) => tasks.find((candidate) => candidate.id === task.id)),
          Stream.filter((current) => current?.lastRunStatus === "failed"),
          Stream.runHead,
          Effect.forkChild,
        );
        yield* service.runNow({ id: task.id });
        const [started] = (yield* threads.getThreadRecords(threadId, ["runs"])).runs;
        const source = {
          ...started!,
          ...(outcome.includes("joined") && { userMessageId: MessageId.make("message:person") }),
        };

        const failedAt = yield* DateTime.now;
        const fails = (
          run: OrchestrationV2Run,
          failure: { readonly class: "usage_limit" | "provider_error"; readonly message: string },
        ) => [
          turnItemUpdatedEvent(
            `event:rollover:error:${run.id}`,
            {
              id: TurnItemId.make(`item:rollover:error:${run.id}`),
              threadId,
              runId: run.id,
              nodeId: run.rootNodeId,
              providerThreadId: run.providerThreadId,
              providerTurnId: null,
              nativeItemRef: null,
              parentItemId: null,
              ordinal: 99 + run.ordinal,
              status: "failed" as const,
              title: null,
              startedAt: failedAt,
              completedAt: failedAt,
              updatedAt: failedAt,
              type: "error" as const,
              failure: { ...failure, code: null, retryable: false },
            },
            failedAt,
          ),
          runEvent(
            `event:rollover:failed:${run.id}`,
            "run.updated",
            { ...run, status: "failed", completedAt: failedAt },
            failedAt,
          ),
        ];
        const limited = fails(source, { class: "usage_limit", message: "Usage limit reached" });
        const continued: OrchestrationV2Run = {
          ...source,
          id: RunId.make("run:rollover:second"),
          ordinal: source.ordinal + 1,
          userMessageId: MessageId.make(
            outcome.includes("by hand") ? "message:resume" : `${ROLLOVER_MESSAGE_PREFIX}second`,
          ),
          providerInstanceId: second,
          manualContinuationOfRunId: source.id,
          status: "running",
          startedAt: failedAt,
          completedAt: null,
        };
        const secondRun = [
          runEvent("event:rollover:continued", "run.created", continued, failedAt),
          ...fails(continued, { class: "provider_error", message: "Second instance failed" }),
        ];
        if (outcome === "continues at that moment" || outcome.includes("by hand"))
          whenAsked = Effect.suspend(() => {
            whenAsked = Effect.void;
            return eventSink.write({ events: secondRun }).pipe(Effect.orDie, Effect.asVoid);
          });
        if (outcome === "continues before the setting goes off")
          whenAsked = Effect.suspend(() => {
            whenAsked = Effect.void;
            return eventSink
              .write({ events: secondRun })
              .pipe(
                Effect.andThen(settings.updateSettings({ instanceRollover: { enabled: false } })),
                Effect.orDie,
                Effect.asVoid,
              );
          });
        yield* eventSink.write({ events: limited });
        if (outcome.endsWith("continues later")) {
          // The task still waits for the first run here, and must not have shown its failure.
          yield* TestClock.adjust("10 seconds");
          assert.equal((yield* service.list()).tasks[0]?.lastRunStatus, "succeeded");
          assert.lengthOf(yield* dueAfterRestart, 1, "the task still waits");
          yield* eventSink.write({ events: secondRun });
        }
        yield* TestClock.adjust("15 seconds").pipe(
          Effect.andThen(Effect.yieldNow),
          Effect.forever,
          Effect.forkChild,
        );
        const shown = yield* Fiber.join(firstFailure);
        assert.equal(Option.getOrUndefined(shown)?.lastRunError, expected);
        assert.equal((yield* service.list()).tasks[0]?.runCount, 1);
        if (outcome.endsWith("does not continue")) {
          yield* settings.updateSettings({ instanceRollover: { enabled: true } });
          assert.lengthOf(yield* dueAfterRestart, 0, "the task showed the failure");
          yield* service.delete({ id: task.id });
          assert.lengthOf(yield* dueAfterRestart, 0, "the task is gone");
        }
      }).pipe(
        Effect.provide(
          ScheduledTaskService.layer.pipe(
            Layer.provide(layerRollover(Effect.suspend(() => whenAsked))),
            Layer.provideMerge(makeScheduledTaskDepsLayer({ sql })),
            Layer.provide(layerSql),
          ),
        ),
      );
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);
