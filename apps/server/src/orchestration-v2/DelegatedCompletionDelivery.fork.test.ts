import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, it } from "@effect/vitest";
import {
  CommandId,
  ContextTransferId,
  EventId,
  MessageId,
  NodeId,
  ProjectId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2Command,
  OrchestrationV2DomainEvent,
} from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";

import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ServerSettings from "../serverSettings.ts";
import { CodexProviderCapabilities } from "./Adapters/CodexAdapterSupport.ts";
import * as CommandReceiptStore from "./CommandReceiptStore.ts";
import * as EffectOutbox from "./EffectOutbox.ts";
import * as EventStore from "./EventStore.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import { pullRequestWakeMessagePrefix } from "./pullRequestWatch.ts";
import * as ThreadManagementService from "./ThreadManagementService.ts";
import * as ProviderReplayHarness from "../../testkit/ProviderReplayHarness.ts";

const instanceId = ProviderInstanceId.make("codex");
const modelSelection = { instanceId, model: "gpt-5.1-codex" };
const adapter = {
  instanceId,
  driver: ProviderDriverKind.make("codex"),
  getCapabilities: () => Effect.succeed(CodexProviderCapabilities),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" as const }),
  openSession: () => Effect.die("Runs here never reach a provider"),
} as ProviderAdapter.ProviderAdapter["Service"];
const layerDatabase = SqlitePersistence.layerMemory;
const layerTest = ThreadManagementService.layer.pipe(
  Layer.provideMerge(
    Layer.mergeAll(
      layerDatabase,
      ProjectionStore.layer.pipe(
        Layer.provide(NodeCrypto.layerDigest),
        Layer.provide(layerDatabase),
      ),
      EventStore.layer.pipe(Layer.provide(layerDatabase)),
      EffectOutbox.layer.pipe(Layer.provide(layerDatabase)),
      ProviderReplayHarness.layerWithRegistry(
        { name: "delegated-work-fork" },
        ProviderAdapterRegistry.layerFromAdapters([adapter]),
        { databaseLayer: layerDatabase, runEffectWorker: false },
      ),
    ),
  ),
  Layer.provideMerge(ServerSettings.layerTest()),
  Layer.provideMerge(CommandReceiptStore.layer.pipe(Layer.provide(layerDatabase))),
);

type MessageDispatch = Extract<OrchestrationV2Command, { readonly type: "message.dispatch" }>;

const createThread = (threadId: ThreadId) =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    yield* orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make(`create:${threadId}`),
      threadId,
      projectId: ProjectId.make("project:delegated-work-fork"),
      title: threadId,
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      createdBy: "user",
      creationSource: "web",
    });
  });

const send = (
  threadId: ThreadId,
  text: string,
  fields: Pick<MessageDispatch, "createdBy" | "creationSource" | "dispatchMode"> &
    Partial<Pick<MessageDispatch, "notification" | "senderThreadId" | "delegatedCompletion">>,
) =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const messageId = MessageId.make(`message:${threadId}:${text}`);
    yield* orchestrator.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make(`send:${threadId}:${text}`),
      threadId,
      messageId,
      text,
      attachments: [],
      ...fields,
    });
    return messageId;
  });

const userSend = (threadId: ThreadId, text: string) =>
  send(threadId, text, {
    createdBy: "user",
    creationSource: "web",
    dispatchMode: { type: "start_immediately" },
  });

const runStates = (threadId: ThreadId) =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const projection = yield* orchestrator.getThreadProjection(threadId);
    return projection.runs.map((run) => `${run.status}${run.queueHeld === true ? ":held" : ""}`);
  });

const applier = (name: string) =>
  Effect.gen(function* () {
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    let sequence = 0;
    return (event: Omit<OrchestrationV2DomainEvent, "id">) =>
      projections.apply({
        ...event,
        id: EventId.make(`event:${name}:${sequence++}`),
      } as OrchestrationV2DomainEvent);
  });

/** Ends a run with a provider failure, as a provider error item and turn end record it. */
const failRun = (threadId: ThreadId, runIndex: number, name: string) =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const apply = yield* applier(name);
    const now = yield* DateTime.now;
    const failed = (yield* orchestrator.getThreadProjection(threadId)).runs[runIndex];
    assert.isDefined(failed);
    if (failed === undefined) return;
    yield* apply({
      type: "turn-item.updated",
      threadId,
      occurredAt: now,
      payload: {
        id: TurnItemId.make(`item:${name}:error`),
        type: "error",
        threadId,
        runId: failed.id,
        nodeId: failed.rootNodeId,
        providerThreadId: failed.providerThreadId,
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: 100 + runIndex,
        status: "failed",
        title: "Provider failure",
        startedAt: now,
        completedAt: now,
        updatedAt: now,
        failure: {
          class: "transport_error",
          message: "Connection refused.",
          code: "econnrefused",
          retryable: null,
        },
      },
    });
    yield* apply({
      type: "run.updated",
      threadId,
      occurredAt: now,
      payload: { ...failed, status: "failed", startedAt: now, completedAt: now },
    });
  });

const holdRun = (threadId: ThreadId, runIndex: number, name: string) =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const apply = yield* applier(name);
    const now = yield* DateTime.now;
    const queued = (yield* orchestrator.getThreadProjection(threadId)).runs[runIndex];
    assert.equal(queued?.status, "queued");
    if (queued === undefined) return;
    yield* apply({
      type: "run.updated",
      threadId,
      occurredAt: now,
      payload: { ...queued, queueHeld: true },
    });
  });

/** Ends the first run with a provider failure and holds the second, as turn end does. */
const failWithHeldQueue = (threadId: ThreadId, name: string) =>
  Effect.gen(function* () {
    yield* failRun(threadId, 0, `${name}:fail`);
    yield* holdRun(threadId, 1, `${name}:hold`);
  });

const agentSend = (threadId: ThreadId, text: string) =>
  send(threadId, text, {
    createdBy: "agent",
    creationSource: "mcp",
    dispatchMode: { type: "queue_after_active" },
  });

it.effect.each([
  [
    "an agent message",
    {
      createdBy: "agent",
      creationSource: "mcp",
      dispatchMode: { type: "queue_after_active" },
    },
  ],
  [
    "a background command wake",
    {
      createdBy: "agent",
      creationSource: "provider",
      dispatchMode: { type: "queue_after_active" },
      notification: {
        source: { kind: "command" },
        outcome: "completed",
        summary: "Command finished",
      },
    },
  ],
] as const)(
  "a message held after a provider failure runs before %s that arrives later",
  ([name, fields]) =>
    Effect.gen(function* () {
      const threadId = ThreadId.make(`thread:failure-hold:${name}`);
      yield* createThread(threadId);
      yield* userSend(threadId, "active");
      yield* send(threadId, "queued by the parent", {
        createdBy: "agent",
        creationSource: "mcp",
        dispatchMode: { type: "queue_after_active" },
      });
      yield* failWithHeldQueue(threadId, `failure-hold:${name}`);
      assert.deepEqual(yield* runStates(threadId), ["failed", "queued:held"]);

      // Delivery order ties go to automatic runs, so the later message needs a later time.
      yield* TestClock.adjust("1 second");
      yield* send(threadId, "later", fields);

      // The held message starts first; the later one waits behind it, not held.
      assert.deepEqual(yield* runStates(threadId), ["failed", "starting", "queued"]);
    }).pipe(Effect.provide(layerTest)),
);

// "Recreate on a new branch" resends the failed message as the user who clicked.
it.effect("a message the user resends from a client starts before the held queue", () =>
  Effect.gen(function* () {
    const threadId = ThreadId.make("thread:failure-hold:user-resend");
    yield* createThread(threadId);
    yield* userSend(threadId, "active");
    yield* agentSend(threadId, "queued by the parent");
    yield* failWithHeldQueue(threadId, "failure-hold:user-resend");

    yield* send(threadId, "resent", {
      createdBy: "user",
      creationSource: "mobile",
      dispatchMode: { type: "queue_after_active" },
    });

    assert.deepEqual(yield* runStates(threadId), ["failed", "queued", "starting"]);
  }).pipe(Effect.provide(layerTest)),
);

// A retry of these failures cannot pass by itself, so the hold stays the user's.
it.effect.each(["usage_limit", "validation_error"] as const)(
  "a message held after a %s failure stays held behind an agent message",
  (failureClass) =>
    Effect.gen(function* () {
      const threadId = ThreadId.make(`thread:failure-hold:${failureClass}`);
      yield* createThread(threadId);
      yield* userSend(threadId, "active");
      yield* send(threadId, "queued", {
        createdBy: "agent",
        creationSource: "mcp",
        dispatchMode: { type: "queue_after_active" },
      });
      yield* failWithHeldQueue(threadId, `failure-hold:${failureClass}-failure`);
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const apply = yield* applier(`failure-hold:${failureClass}`);
      const now = yield* DateTime.now;
      const error = (yield* orchestrator.getThreadProjection(threadId)).turnItems.find(
        (item) => item.type === "error",
      );
      assert.equal(error?.type, "error");
      if (error?.type !== "error") return;
      yield* apply({
        type: "turn-item.updated",
        threadId,
        occurredAt: now,
        payload: { ...error, failure: { ...error.failure, class: failureClass } },
      });

      yield* send(threadId, "later", {
        createdBy: "agent",
        creationSource: "mcp",
        dispatchMode: { type: "queue_after_active" },
      });

      assert.deepEqual(yield* runStates(threadId), ["failed", "queued:held", "starting"]);
    }).pipe(Effect.provide(layerTest)),
);

it.effect("a Stop hold stays held when a wake that started ahead of it fails", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const threadId = ThreadId.make("thread:failure-hold:stop");
    yield* createThread(threadId);
    yield* userSend(threadId, "active");
    yield* agentSend(threadId, "queued before the stop");
    yield* orchestrator.dispatch({
      type: "thread.stop",
      commandId: CommandId.make("stop:failure-hold"),
      threadId,
    });
    assert.deepEqual(yield* runStates(threadId), ["interrupted", "queued:held"]);
    // Upstream: an agent's message starts on the stopped thread; the hold is the user's.
    yield* agentSend(threadId, "wake");
    yield* failRun(threadId, 2, "failure-hold:stop:wake");

    yield* agentSend(threadId, "next wake");

    assert.deepEqual(yield* runStates(threadId), [
      "interrupted",
      "queued:held",
      "failed",
      "starting",
    ]);
  }).pipe(Effect.provide(layerTest)),
);

/**
 * A parent with one delegated child whose original task already reported its
 * result. The parent's turn ended, so a later delivery opens a new generation.
 */
const delegatedChildWithResult = (name: string) =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const parentThreadId = ThreadId.make(`thread:later-run-parent:${name}`);
    yield* createThread(parentThreadId);
    yield* userSend(parentThreadId, "parent");
    const parentRun = (yield* orchestrator.getThreadProjection(parentThreadId)).runs.at(-1)!;
    yield* orchestrator.dispatch({
      type: "delegated_task.request",
      commandId: CommandId.make(`delegate:${name}`),
      parentThreadId,
      parentRunId: parentRun.id,
      parentNodeId: parentRun.rootNodeId!,
      task: `original task ${name}`,
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      completionWake: "always",
      createdBy: "agent",
      creationSource: "mcp",
    });
    const parent = yield* orchestrator.getThreadProjection(parentThreadId);
    const original = parent.subagents[0]!;
    const childThreadId = original.childThreadId!;
    const child = yield* orchestrator.getThreadProjection(childThreadId);
    const apply = yield* applier(`later-run:${name}`);
    const now = yield* DateTime.now;
    yield* apply({
      type: "run.updated",
      threadId: childThreadId,
      occurredAt: now,
      payload: { ...child.runs[0]!, status: "completed", startedAt: now, completedAt: now },
    });
    yield* apply({
      type: "subagent.updated",
      threadId: parentThreadId,
      occurredAt: now,
      payload: {
        ...original,
        status: "completed",
        result: "Interim result",
        completedAt: now,
        completionDelivery: { state: "acknowledged", observedByRunId: parent.runs[0]!.id },
      },
    });
    yield* apply({
      type: "context-transfer.created",
      threadId: parentThreadId,
      occurredAt: now,
      payload: {
        ...child.contextTransfers[0]!,
        id: ContextTransferId.make(`transfer:original-result:${name}`),
        type: "subagent_result",
        sourceThreadId: childThreadId,
        targetThreadId: parentThreadId,
        sourcePoint: { threadId: childThreadId, runId: child.runs[0]!.id },
        targetRunId: parent.runs[0]!.id,
      },
    });
    yield* apply({
      type: "run.updated",
      threadId: parentThreadId,
      occurredAt: now,
      payload: { ...parent.runs[0]!, status: "completed", completedAt: now },
    });
    return { parentThreadId, childThreadId, originalId: original.id, apply, now };
  });

/** The child watches its own PR, and T3 wakes it on a failed check or a comment. */
const watchedPullRequestWake = (childThreadId: ThreadId, outcome: "failed" | "updated", nth = 1) =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    yield* orchestrator.dispatch({
      type: "thread.pull-request.watch",
      commandId: CommandId.make(`watch:${childThreadId}:${nth}`),
      threadId: childThreadId,
      host: "github.com",
      repository: "acme/app",
      number: 7,
      watching: true,
      link: { url: "https://github.com/acme/app/pull/7", source: "agent" },
    });
    const { thread } = yield* orchestrator.getThreadRecords(childThreadId, []);
    const watch = thread.pullRequests?.[0]?.watch;
    assert.isDefined(watch);
    if (watch === undefined) return MessageId.make("no-watch");
    // The way of the watch itself, not a message of a test.
    const messageId = MessageId.make(
      `${pullRequestWakeMessagePrefix({ host: "github.com", repository: "acme/app", number: 7 })}${nth}`,
    );
    yield* orchestrator.dispatch({
      type: "thread.pull-request-watch.sync",
      commandId: CommandId.make(`watch-sync:${childThreadId}:${nth}`),
      threadId: childThreadId,
      host: "github.com",
      repository: "acme/app",
      number: 7,
      startedAt: watch.startedAt,
      watch: { ...watch, headSha: "abc1234" },
      wake: {
        messageId,
        text: "Pull request #7 changed",
        notification: {
          source: { kind: "monitor" },
          outcome,
          summary: "#7 changed",
        },
      },
    });
    return messageId;
  });

const nestedDelegatedCompletion = (childThreadId: ThreadId, name: string) =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const apply = yield* applier(`nested:${name}`);
    const now = yield* DateTime.now;
    const childRun = (yield* orchestrator.getThreadProjection(childThreadId)).runs[0]!;
    const grandchildTaskId = NodeId.make(`node:grandchild:${name}`);
    const messageId = MessageId.make(`message:nested-completion:${name}`);
    yield* apply({
      type: "subagent.updated",
      threadId: childThreadId,
      occurredAt: now,
      payload: {
        id: grandchildTaskId,
        threadId: childThreadId,
        runId: childRun.id,
        parentNodeId: childRun.rootNodeId!,
        origin: "app_owned",
        createdBy: "agent",
        driver: adapter.driver,
        providerInstanceId: instanceId,
        providerThreadId: null,
        childThreadId: ThreadId.make(`thread:grandchild:${name}`),
        nativeTaskRef: null,
        prompt: "Review the change.",
        title: "Review",
        model: null,
        completionWake: "always",
        completionDelivery: { state: "claimed", observedByRunId: null },
        status: "completed",
        result: "Review done",
        startedAt: now,
        completedAt: now,
        updatedAt: now,
      },
    });
    yield* apply({
      type: "run.updated",
      threadId: childThreadId,
      occurredAt: now,
      payload: {
        ...childRun,
        delegatedCompletion: {
          disposition: "open",
          nextGeneration: 2,
          delivery: { generation: 1, messageId, taskIds: [grandchildTaskId] },
        },
      },
    });
    yield* orchestrator.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make(`nested-completion:${name}`),
      threadId: childThreadId,
      messageId,
      text: "Your delegated task finished.",
      attachments: [],
      dispatchMode: { type: "queue_after_active" },
      createdBy: "agent",
      creationSource: "server",
      delegatedCompletion: {
        parentRunId: childRun.id,
        generation: 1,
        taskIds: [grandchildTaskId],
      },
    });
    return messageId;
  });

// The last is t3_worktree_handoff with threadId: the lead restarts a delegate in a new worktree.
it.effect.each([
  "a background command",
  "a failed check of a watched pull request",
  "a comment on a watched pull request",
  "a nested delegated task",
  "the lead's continuation",
])("a delegated child's later run from %s reaches the parent once, as its own task", (source) =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const { parentThreadId, childThreadId, originalId, apply, now } =
      yield* delegatedChildWithResult(source);
    const originalBefore = (yield* orchestrator.getThreadProjection(parentThreadId)).subagents.find(
      (task) => task.id === originalId,
    );

    const messageId = source.endsWith("a watched pull request")
      ? yield* watchedPullRequestWake(
          childThreadId,
          source.startsWith("a failed check") ? "failed" : "updated",
        )
      : source === "a background command"
        ? yield* send(childThreadId, "background command finished", {
            createdBy: "agent",
            creationSource: "provider",
            dispatchMode: { type: "queue_after_active" },
            notification: {
              source: { kind: "command" },
              outcome: "completed",
              summary: "Command finished",
            },
          })
        : source === "a nested delegated task"
          ? yield* nestedDelegatedCompletion(childThreadId, source)
          : yield* send(childThreadId, "continue in the new worktree", {
              createdBy: "agent",
              creationSource: "mcp",
              dispatchMode: { type: "queue_after_active" },
              senderThreadId: parentThreadId,
            });

    const wakeRun = (yield* orchestrator.getThreadProjection(childThreadId)).runs.find(
      (run) => run.userMessageId === messageId,
    );
    assert.isDefined(wakeRun?.delegatedTaskId);
    if (wakeRun?.delegatedTaskId === undefined) return;
    yield* apply({
      type: "run.updated",
      threadId: childThreadId,
      occurredAt: now,
      payload: { ...wakeRun, status: "completed", startedAt: now, completedAt: now },
    });
    yield* orchestrator.recoverDelegatedTasks;
    yield* orchestrator.recoverDelegatedTasks;

    const parent = yield* orchestrator.getThreadProjection(parentThreadId);
    const followup = parent.subagents.find((task) => task.id === wakeRun.delegatedTaskId);
    assert.equal(followup?.status, "completed");
    assert.equal(followup?.completionDelivery?.state, "claimed");
    assert.deepEqual(parent.runs[0]?.delegatedCompletion?.delivery?.taskIds, [
      wakeRun.delegatedTaskId,
    ]);
    assert.equal(
      parent.contextTransfers.filter(
        (transfer) =>
          transfer.type === "subagent_result" && transfer.sourceThreadId === childThreadId,
      ).length,
      2,
    );
    assert.deepEqual(
      parent.subagents.find((task) => task.id === originalId),
      originalBefore,
    );
  }).pipe(Effect.provide(layerTest)),
);

it.effect("a delegated child's own wake does not report to a parent that cancelled it", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const { parentThreadId, childThreadId, originalId } =
      yield* delegatedChildWithResult("cancelled");
    // What task_cancel dispatches.
    yield* orchestrator.dispatch({
      type: "delegated_task.completion-delivery.dispose",
      commandId: CommandId.make("cancel:dispose"),
      parentThreadId,
      taskId: originalId,
    });
    yield* orchestrator.dispatch({
      type: "thread.stop",
      commandId: CommandId.make("cancel:stop"),
      threadId: childThreadId,
      stopDelegatedTasks: false,
    });

    const wake = yield* send(childThreadId, "background command finished", {
      createdBy: "agent",
      creationSource: "provider",
      dispatchMode: { type: "queue_after_active" },
      notification: { source: { kind: "command" }, outcome: "completed", summary: "Done" },
    });
    const child = yield* orchestrator.getThreadProjection(childThreadId);
    assert.isUndefined(child.runs.find((run) => run.userMessageId === wake)?.delegatedTaskId);
    assert.lengthOf((yield* orchestrator.getThreadProjection(parentThreadId)).subagents, 1);
  }).pipe(Effect.provide(layerTest)),
);

it.effect("each wake of a watched pull request has its own result, also when they overlap", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const { parentThreadId, childThreadId } = yield* delegatedChildWithResult("overlap");
    const first = yield* watchedPullRequestWake(childThreadId, "failed");
    const second = yield* watchedPullRequestWake(childThreadId, "updated", 2);
    const { runs } = yield* orchestrator.getThreadProjection(childThreadId);
    const taskIds = [first, second].map(
      (id) => runs.find((run) => run.userMessageId === id)?.delegatedTaskId,
    );
    assert.isDefined(taskIds[0]);
    assert.isDefined(taskIds[1]);
    assert.notEqual(taskIds[0], taskIds[1]);
    assert.lengthOf((yield* orchestrator.getThreadProjection(parentThreadId)).subagents, 3);
  }).pipe(Effect.provide(layerTest)),
);

it.effect("a lead and its subagent that ask at the same time get one watch", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const { parentThreadId, childThreadId } = yield* delegatedChildWithResult("one watcher");
    const watch = (threadId: ThreadId, watching = true) =>
      orchestrator
        .dispatch({
          type: "thread.pull-request.watch",
          commandId: CommandId.make(`one-watch:${watching}:${threadId}`),
          threadId,
          host: "github.com",
          repository: "acme/app",
          number: 7,
          watching,
          link: { url: "https://github.com/acme/app/pull/7", source: "agent" },
        })
        .pipe(Effect.exit);
    yield* Effect.all([watch(parentThreadId), watch(childThreadId)], { concurrency: "unbounded" });
    const watchers = yield* Effect.filter([parentThreadId, childThreadId], (threadId) =>
      orchestrator
        .getThreadRecords(threadId, [])
        .pipe(Effect.map(({ thread }) => thread.pullRequests?.[0]?.watch !== undefined)),
    );
    assert.lengthOf(watchers, 1);
  }).pipe(Effect.provide(layerTest)),
);

it.effect("a wake that its watch drops before it runs tells the parent nothing", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const { parentThreadId, childThreadId, apply, now } =
      yield* delegatedChildWithResult("dropped wake");
    const messageId = yield* watchedPullRequestWake(childThreadId, "updated");
    const wakeRun = (yield* orchestrator.getThreadProjection(childThreadId)).runs.find(
      (run) => run.userMessageId === messageId,
    )!;
    yield* apply({
      type: "run.updated",
      threadId: childThreadId,
      occurredAt: now,
      payload: { ...wakeRun, status: "cancelled", startedAt: null, completedAt: now },
    });
    yield* orchestrator.recoverDelegatedTasks;
    const { subagents } = yield* orchestrator.getThreadProjection(parentThreadId);
    const dropped = subagents.find((task) => task.id === wakeRun.delegatedTaskId);
    assert.equal(dropped?.status, "cancelled");
    assert.equal(dropped?.completionDelivery?.state, "disposed");
  }).pipe(Effect.provide(layerTest)),
);

it.effect("a wake after a dropped one still reports, also while an earlier one works", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const { childThreadId, apply, now } = yield* delegatedChildWithResult("after a dropped wake");
    yield* watchedPullRequestWake(childThreadId, "failed");
    const runOf = (messageId: MessageId) =>
      orchestrator
        .getThreadProjection(childThreadId)
        .pipe(Effect.map(({ runs }) => runs.find((run) => run.userMessageId === messageId)!));
    yield* TestClock.adjust("1 second");
    const dropped = yield* runOf(yield* watchedPullRequestWake(childThreadId, "updated", 2));
    yield* apply({
      type: "run.updated",
      threadId: childThreadId,
      occurredAt: now,
      payload: { ...dropped, status: "cancelled", startedAt: null, completedAt: now },
    });
    yield* orchestrator.recoverDelegatedTasks;
    yield* TestClock.adjust("1 second");
    const next = yield* runOf(yield* watchedPullRequestWake(childThreadId, "failed", 3));
    assert.isDefined(next.delegatedTaskId);
  }).pipe(Effect.provide(layerTest)),
);

/** Ends a run of the child and lets the lead hear it, as the end of a turn does. */
const finishRun = (childThreadId: ThreadId, messageId: MessageId) =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const apply = yield* applier(`finish:${messageId}`);
    const now = yield* DateTime.now;
    const run = (yield* orchestrator.getThreadProjection(childThreadId)).runs.find(
      (candidate) => candidate.userMessageId === messageId,
    )!;
    yield* apply({
      type: "run.updated",
      threadId: childThreadId,
      occurredAt: now,
      payload: { ...run, status: "completed", startedAt: now, completedAt: now },
    });
    yield* orchestrator.recoverDelegatedTasks;
    yield* orchestrator.recoverDelegatedTasks;
    return run.delegatedTaskId;
  });

const cancelChild = (parentThreadId: ThreadId, childThreadId: ThreadId, taskId: NodeId) =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    // What task_cancel dispatches.
    yield* orchestrator.dispatch({
      type: "delegated_task.completion-delivery.dispose",
      commandId: CommandId.make(`cancel:dispose:${taskId}`),
      parentThreadId,
      taskId,
    });
    yield* orchestrator.dispatch({
      type: "thread.stop",
      commandId: CommandId.make(`cancel:stop:${taskId}`),
      threadId: childThreadId,
      stopDelegatedTasks: false,
    });
  });

it.effect(
  "a cancelled child that gets new work reports each wake once, until the next cancel",
  () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const { parentThreadId, childThreadId, originalId } =
        yield* delegatedChildWithResult("cancel and new work");
      yield* cancelChild(parentThreadId, childThreadId, originalId);
      yield* TestClock.adjust("1 second");
      const followupId = yield* finishRun(
        childThreadId,
        yield* send(childThreadId, "do this instead", {
          createdBy: "agent",
          creationSource: "mcp",
          dispatchMode: { type: "queue_after_active" },
          senderThreadId: parentThreadId,
        }),
      );
      assert.isDefined(followupId);
      if (followupId === undefined) return;

      yield* TestClock.adjust("1 second");
      const wakeTaskId = yield* finishRun(
        childThreadId,
        yield* watchedPullRequestWake(childThreadId, "failed"),
      );
      assert.isDefined(wakeTaskId);
      const parent = yield* orchestrator.getThreadProjection(parentThreadId);
      const results = parent.contextTransfers.filter(
        (transfer) =>
          transfer.type === "subagent_result" && transfer.sourceThreadId === childThreadId,
      );
      assert.lengthOf(results, 3);
      assert.equal(
        parent.subagents.find((task) => task.id === wakeTaskId)?.completionDelivery?.state,
        "claimed",
      );

      yield* TestClock.adjust("1 second");
      yield* cancelChild(parentThreadId, childThreadId, wakeTaskId!);
      const late = yield* send(childThreadId, "background command finished", {
        createdBy: "agent",
        creationSource: "provider",
        dispatchMode: { type: "queue_after_active" },
        notification: { source: { kind: "command" }, outcome: "completed", summary: "Done" },
      });
      const { runs } = yield* orchestrator.getThreadProjection(childThreadId);
      assert.isUndefined(runs.find((run) => run.userMessageId === late)?.delegatedTaskId);
    }).pipe(Effect.provide(layerTest)),
);

it.effect("a lead, its subagent and theirs that ask at the same time get one watch", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const { parentThreadId, childThreadId, apply, now } =
      yield* delegatedChildWithResult("nested watcher");
    const { thread } = yield* orchestrator.getThreadRecords(childThreadId, []);
    const nestedIds = ["one", "two"].map((name) => ThreadId.make(`thread:nested:${name}`));
    for (const id of nestedIds) {
      yield* apply({
        type: "thread.created",
        threadId: id,
        occurredAt: now,
        payload: {
          ...thread,
          id,
          lineage: { ...thread.lineage, parentThreadId: childThreadId },
        },
      });
    }
    const family = [parentThreadId, childThreadId, ...nestedIds];
    const watch = (threadId: ThreadId, round: number, watching = true) =>
      orchestrator
        .dispatch({
          type: "thread.pull-request.watch",
          commandId: CommandId.make(`nested-watch:${round}:${watching}:${threadId}`),
          threadId,
          host: "github.com",
          repository: "acme/app",
          number: 7,
          watching,
          link: { url: "https://github.com/acme/app/pull/7", source: "agent" },
        })
        .pipe(Effect.exit);
    const watchers = Effect.filter(family, (threadId) =>
      orchestrator
        .getThreadRecords(threadId, [])
        .pipe(Effect.map(({ thread }) => thread.pullRequests?.[0]?.watch !== undefined)),
    );
    // Whoever asks first gets it, at any depth.
    for (const [round, first] of family.entries()) {
      yield* Effect.forEach(
        [first, ...family.filter((id) => id !== first)],
        (id) => watch(id, round),
        { concurrency: "unbounded" },
      );
      const watching = yield* watchers;
      assert.lengthOf(watching, 1, `${first} first`);
      yield* TestClock.adjust("1 second");
      for (const id of watching) yield* watch(id, round, false);
    }
  }).pipe(Effect.provide(layerTest)),
);

it.effect("a wake that was read before the lead was archived starts no turn", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const { parentThreadId, childThreadId } = yield* delegatedChildWithResult("archived lead");
    yield* watchedPullRequestWake(childThreadId, "failed").pipe(
      Effect.flatMap((messageId) => finishRun(childThreadId, messageId)),
    );
    const { thread } = yield* orchestrator.getThreadRecords(childThreadId, []);
    const watch = thread.pullRequests![0]!.watch!;
    yield* TestClock.adjust("1 second");
    yield* orchestrator.dispatch({
      type: "thread.archive",
      commandId: CommandId.make("archive:lead"),
      threadId: parentThreadId,
    });
    const key = { host: "github.com", repository: "acme/app", number: 7 };
    const late = yield* orchestrator
      .dispatch({
        type: "thread.pull-request-watch.sync",
        commandId: CommandId.make("archived-lead-wake"),
        threadId: childThreadId,
        ...key,
        startedAt: watch.startedAt,
        watch: { ...watch, headSha: "def5678" },
        wake: {
          messageId: MessageId.make(`${pullRequestWakeMessagePrefix(key)}late`),
          text: "Pull request #7 changed",
          notification: { source: { kind: "monitor" }, outcome: "failed", summary: "#7 changed" },
        },
      })
      .pipe(Effect.exit);
    assert.equal(late._tag, "Failure");
    assert.lengthOf((yield* orchestrator.getThreadProjection(childThreadId)).runs, 2);
  }).pipe(Effect.provide(layerTest)),
);

const commandWake = (threadId: ThreadId, text: string) =>
  send(threadId, text, {
    createdBy: "agent",
    creationSource: "provider",
    dispatchMode: { type: "queue_after_active" },
    notification: { source: { kind: "command" }, outcome: "completed", summary: "Done" },
  });

it.effect("the newest task decides whether a cancelled child reports, not a peer's message", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const { parentThreadId, childThreadId, originalId } =
      yield* delegatedChildWithResult("cancel and peer");
    const taskOf = (messageId: MessageId) =>
      orchestrator
        .getThreadProjection(childThreadId)
        .pipe(
          Effect.map(
            ({ runs }) => runs.find((run) => run.userMessageId === messageId)?.delegatedTaskId,
          ),
        );
    yield* cancelChild(parentThreadId, childThreadId, originalId);
    yield* TestClock.adjust("1 second");
    const peer = yield* send(childThreadId, "a question of a peer", {
      createdBy: "agent",
      creationSource: "mcp",
      dispatchMode: { type: "queue_after_active" },
      senderThreadId: ThreadId.make("thread:peer"),
    });
    assert.isDefined(yield* taskOf(peer));
    assert.isUndefined(yield* taskOf(yield* commandWake(childThreadId, "while the peer waits")));
  }).pipe(Effect.provide(layerTest)),
);

it.effect("a child whose finished follow-up was cancelled reports nothing more", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const { parentThreadId, childThreadId } = yield* delegatedChildWithResult("cancelled followup");
    yield* TestClock.adjust("1 second");
    const followupId = yield* finishRun(
      childThreadId,
      yield* send(childThreadId, "one more thing", {
        createdBy: "agent",
        creationSource: "mcp",
        dispatchMode: { type: "queue_after_active" },
        senderThreadId: parentThreadId,
      }),
    );
    yield* cancelChild(parentThreadId, childThreadId, followupId!);
    const late = yield* commandWake(childThreadId, "after the cancel");
    const { runs } = yield* orchestrator.getThreadProjection(childThreadId);
    assert.isUndefined(runs.find((run) => run.userMessageId === late)?.delegatedTaskId);
  }).pipe(Effect.provide(layerTest)),
);

it.effect.each(["settled", "active"] as const)(
  "a final notice that waits behind a turn meets a lead that is %s",
  (lead) =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const { parentThreadId, childThreadId } = yield* delegatedChildWithResult(`final ${lead}`);
      // Its result does not wake the lead, which would bring a settled one back.
      const active = yield* send(childThreadId, "a long turn for a peer", {
        createdBy: "agent",
        creationSource: "mcp",
        dispatchMode: { type: "queue_after_active" },
        senderThreadId: ThreadId.make("thread:peer"),
      });
      const key = { host: "github.com", repository: "acme/app", number: 7 };
      const startWatch = (number: number, source: "agent" | "manual") =>
        orchestrator.dispatch({
          type: "thread.pull-request.watch",
          commandId: CommandId.make(`final-watch:${number}`),
          threadId: childThreadId,
          ...key,
          number,
          watching: true,
          link: { url: `https://github.com/acme/app/pull/${number}`, source },
        });
      yield* startWatch(7, "agent");
      const { thread } = yield* orchestrator.getThreadRecords(childThreadId, []);
      const watch = thread.pullRequests![0]!.watch!;
      const messageId = MessageId.make(`${pullRequestWakeMessagePrefix(key)}final`);
      yield* orchestrator.dispatch({
        type: "thread.pull-request-watch.sync",
        commandId: CommandId.make("final-notice"),
        threadId: childThreadId,
        ...key,
        startedAt: watch.startedAt,
        watch: null,
        endedWatch: watch,
        wake: {
          messageId,
          text: "Pull request #7 closed",
          notification: { source: { kind: "monitor" }, outcome: "updated", summary: "#7 closed" },
        },
      });
      const statusOf = orchestrator
        .getThreadProjection(childThreadId)
        .pipe(
          Effect.map(({ runs }) => runs.find((run) => run.userMessageId === messageId)?.status),
        );
      assert.equal(yield* statusOf, "queued");
      yield* TestClock.adjust("1 second");
      if (lead === "settled") {
        yield* orchestrator.dispatch({
          type: "thread.settle",
          commandId: CommandId.make("settle:lead"),
          threadId: parentThreadId,
        });
      }
      yield* finishRun(childThreadId, active);
      yield* TestClock.adjust("1 second");
      // Any change of a watch starts the queue, as the end of a turn does.
      yield* startWatch(8, "manual");
      assert.equal(yield* statusOf, lead === "settled" ? "cancelled" : "starting");
    }).pipe(Effect.provide(layerTest)),
);

it.effect("a wake that loses a part nobody hears still waits for the checks of the other", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const { parentThreadId, childThreadId } = yield* delegatedChildWithResult("combined");
    const active = yield* send(childThreadId, "a long turn for a peer", {
      createdBy: "agent",
      creationSource: "mcp",
      dispatchMode: { type: "queue_after_active" },
      senderThreadId: ThreadId.make("thread:peer"),
    });
    const key = (number: number) => ({ host: "github.com", repository: "acme/app", number });
    let nth = 0;
    const setWatching = (number: number, watching: boolean, byAgent = false) =>
      orchestrator.dispatch({
        type: "thread.pull-request.watch",
        commandId: CommandId.make(`combined-watch:${nth++}`),
        threadId: childThreadId,
        ...key(number),
        watching,
        ...(byAgent && {
          link: { url: `https://github.com/acme/app/pull/${number}`, source: "agent" as const },
        }),
      });
    yield* setWatching(7, true, true);
    yield* setWatching(8, true, true);
    const { thread } = yield* orchestrator.getThreadRecords(childThreadId, []);
    const watchOf = (number: number) =>
      thread.pullRequests!.find((link) => link.number === number)!.watch!;
    const messageId = MessageId.make("message:pr-watch:combined");
    const section = (summary: string) => ({ text: summary, outcome: "failed" as const, summary });
    yield* orchestrator.dispatch({
      type: "thread.pull-request-watch.sync",
      commandId: CommandId.make("combined-wake"),
      threadId: childThreadId,
      ...key(7),
      startedAt: watchOf(7).startedAt,
      watch: null,
      endedWatch: watchOf(7),
      others: [
        {
          ...key(8),
          startedAt: watchOf(8).startedAt,
          watch: { ...watchOf(8), headSha: "abc1234", checksPending: false },
        },
      ],
      wake: {
        messageId,
        text: "#7 closed, #8 failed",
        notification: { source: { kind: "monitor" }, outcome: "failed", summary: "Two changes" },
        sections: [section("#7 closed"), section("#8 failed")],
      },
    });
    yield* TestClock.adjust("1 second");
    yield* orchestrator.dispatch({
      type: "thread.settle",
      commandId: CommandId.make("combined-settle"),
      threadId: parentThreadId,
    });
    yield* TestClock.adjust("1 second");
    // A person goes on with #8, and a push waits for its new checks.
    yield* setWatching(8, false);
    yield* setWatching(8, true);
    yield* orchestrator.dispatch({
      type: "thread.pull-request-watch.checks-reopen",
      commandId: CommandId.make("combined-push"),
      threadId: childThreadId,
      afterPush: true,
    });
    yield* finishRun(childThreadId, active);
    yield* TestClock.adjust("1 second");
    yield* setWatching(8, true);
    const { runs } = yield* orchestrator.getThreadProjection(childThreadId);
    assert.equal(runs.find((run) => run.userMessageId === messageId)?.status, "queued");
  }).pipe(Effect.provide(layerTest)),
);
