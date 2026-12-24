import { assert, it } from "@effect/vitest";
import {
  ProjectId,
  RunId,
  ScheduledTaskId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2Run } from "@t3tools/contracts/orchestrationV2";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import {
  makeThread,
  runEvent,
  threadCreatedEvent,
  turnItemUpdatedEvent,
} from "../../testkit/PersistenceFixtures.ts";
import { makeScheduledTaskServiceLayer } from "../../testkit/ScheduledTaskHarness.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ScheduledTaskService from "./ScheduledTaskService.ts";

it.effect("a scheduled run that switches to another instance is one run of its task", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(Date.parse("2026-11-01T07:00:00.000Z"));
    const sql = yield* SqlClient.SqlClient;
    const projectId = ProjectId.make("project:test");
    const threadId = ThreadId.make("thread:rollover");
    const codex = ProviderInstanceId.make("codex");
    yield* Effect.gen(function* () {
      const eventSink = yield* EventSink.EventSinkV2;
      const threads = yield* ThreadManagementService.ThreadManagementService;
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      const createdAt = yield* DateTime.now;
      yield* eventSink.write({
        events: [
          threadCreatedEvent(
            "event:rollover:thread",
            makeThread(threadId, createdAt, { projectId }),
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
        modelSelection: { instanceId: codex, model: "gpt-5.4" },
        runtimeMode: "full-access",
        interactionMode: "default",
      });
      const nextStatus = (status: string) =>
        service.subscribeList().pipe(
          Stream.map(({ tasks }) => tasks.find((candidate) => candidate.id === task.id)),
          Stream.filter((current) => current?.lastRunStatus === status),
          Stream.runHead,
          Effect.forkChild,
        );
      yield* service.runNow({ id: task.id });
      const source = (yield* threads.getThreadRecords(threadId, ["runs"])).runs[0]!;

      const limited = yield* nextStatus("failed");
      const failedAt = yield* DateTime.now;
      yield* eventSink.write({
        events: [
          turnItemUpdatedEvent(
            "event:rollover:error",
            {
              id: TurnItemId.make("item:rollover:error"),
              threadId,
              runId: source.id,
              nodeId: source.rootNodeId,
              providerThreadId: source.providerThreadId,
              providerTurnId: null,
              nativeItemRef: null,
              parentItemId: null,
              ordinal: 99,
              status: "failed",
              title: null,
              startedAt: failedAt,
              completedAt: failedAt,
              updatedAt: failedAt,
              type: "error",
              failure: {
                class: "usage_limit",
                message: "Usage limit reached",
                code: null,
                retryable: false,
              },
            },
            failedAt,
          ),
          runEvent(
            "event:rollover:failed",
            "run.updated",
            { ...source, status: "failed", completedAt: failedAt },
            failedAt,
          ),
        ],
      });
      yield* Fiber.join(limited);

      const succeeded = yield* nextStatus("succeeded");
      const continued: OrchestrationV2Run = {
        ...source,
        id: RunId.make("run:rollover:second"),
        ordinal: source.ordinal + 1,
        providerInstanceId: ProviderInstanceId.make("codex_second"),
        manualContinuationOfRunId: source.id,
        status: "running",
        startedAt: failedAt,
        completedAt: null,
      };
      yield* eventSink.write({
        events: [runEvent("event:rollover:continued", "run.created", continued, failedAt)],
      });
      yield* Fiber.join(succeeded);
      yield* eventSink.write({
        events: [
          runEvent(
            "event:rollover:completed",
            "run.updated",
            { ...continued, status: "completed", completedAt: failedAt },
            failedAt,
          ),
        ],
      });

      const [row] = (yield* service.list()).tasks;
      assert.equal(row?.lastRunStatus, "succeeded");
      assert.isNull(row?.lastRunError ?? null);
      assert.equal(row?.runCount, 1);
    }).pipe(Effect.provide(makeScheduledTaskServiceLayer({ sql })));
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);
