/**
 * Fork: which threads that stopped at a usage limit switch to another instance of their group. It
 * applies `instanceRolloverRule.ts` to the stored state. The worker only proposes: the
 * Orchestrator asks again under the thread lock, right before it accepts the continuation.
 */
import type { RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { rolloverGroupOf } from "@t3tools/contracts/forkInstanceRollover";
import type {
  OrchestrationV2AppThread,
  OrchestrationV2Command,
  OrchestrationV2DomainEvent,
  OrchestrationV2Notification,
  OrchestrationV2Run,
  OrchestrationV2ThreadProjection,
} from "@t3tools/contracts/orchestrationV2";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { modelSelectionsEqual } from "@t3tools/shared/model";
import { latestExecutedRun } from "@t3tools/shared/orchestrationV2ThreadError";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import { makeThreadAccounts } from "./accounts/threadAccounts.ts";
import {
  continuationsOf,
  continuedRuns,
  isSwitch,
  mayRollOver,
  refusalOf,
  refusalsByRun,
  switchTarget,
  UNKNOWN_RESET_WATCH_MS,
  watchedUntil,
} from "./instanceRolloverRule.ts";

export { recoveryChoice } from "./instanceRolloverRule.ts";

type MessageDispatch = Extract<OrchestrationV2Command, { readonly type: "message.dispatch" }>;
type RunUpdated = Extract<OrchestrationV2DomainEvent, { readonly type: "run.updated" }>;
type DispatchProjection = Pick<OrchestrationV2ThreadProjection, "thread" | "runs" | "messages">;

/** A crash loop cancels each continuation before it starts; after this many the thread waits. */
const MAX_UNSENT_CONTINUATIONS = 3;
/** More than the runs that a day of refusals can add to a thread. */
const RECENT_RUNS = 100;
/** Before every limit, for a query that `limitedSince` bounds. */
const LONG_AGO = DateTime.makeUnsafe("0000-01-01T00:00:00.000Z");

export interface DueSwitch {
  readonly thread: OrchestrationV2AppThread;
  readonly run: OrchestrationV2Run;
  readonly instanceId: ProviderInstanceId;
  /** Continuations of this run that a restart cancelled before they started. */
  readonly unsent: number;
}

export class InstanceRolloverStaleError extends Schema.TaggedError<InstanceRolloverStaleError>()(
  "InstanceRolloverStaleError",
  {},
) {
  override get message(): string {
    return "The thread no longer switches to this instance by itself.";
  }
}

export class InstanceRollover extends Context.Service<
  InstanceRollover,
  {
    /** The limited threads that switch now. */
    readonly due: Effect.Effect<ReadonlyArray<DueSwitch>, ProjectionStore.ProjectionStoreV2Error>;
    /**
     * Whether the failed `run` is about to continue on another instance, or did already. A caller
     * reports the failure on false, so from then on the run is never switched.
     */
    readonly goesOn: (
      run: OrchestrationV2Run,
    ) => Effect.Effect<boolean, ProjectionStore.ProjectionStoreV2Error>;
    /** `goesOn`, with a pause before true for a caller that asks again. */
    readonly pauseWhileItGoesOn: (
      run: OrchestrationV2Run,
    ) => Effect.Effect<boolean, ProjectionStore.ProjectionStoreV2Error>;
    /** Delegated threads that ended at a limit and do not go on, while their task is open. */
    readonly abandoned: Effect.Effect<
      ReadonlyArray<OrchestrationV2Run>,
      ProjectionStore.ProjectionStoreV2Error
    >;
    /**
     * Checks a switch of the worker under the thread lock, and moves the messages queued on the
     * full instance along. `continues` is the run whose delegated task the new run takes over.
     */
    readonly accept: <Projection extends DispatchProjection, E>(
      command: MessageDispatch,
      projection: Projection,
      emit: (event: Omit<RunUpdated, "id">) => Effect.Effect<unknown, E>,
    ) => Effect.Effect<
      { readonly projection: Projection; readonly continues: RunId | undefined },
      E | InstanceRolloverStaleError | ProjectionStore.ProjectionStoreV2Error
    >;
    /** Which account runs a command, and a queued message when it is delivered. */
    readonly accounts: ReturnType<typeof makeThreadAccounts>;
    /** The server did not continue this run after all. */
    readonly refused: (runId: RunId) => Effect.Effect<void>;
    /** The timeline line of a resumed run, which tells when and to where the switch moved it. */
    readonly resumeNotice: (
      command: MessageDispatch,
      projection: Pick<OrchestrationV2ThreadProjection, "runs" | "turnItems">,
    ) => Effect.Effect<OrchestrationV2Notification>;
  }
>()("t3/fork/InstanceRollover") {}

const make = Effect.gen(function* () {
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const settings = yield* ServerSettings.ServerSettingsService;
  const sql = yield* SqlClient.SqlClient;
  // Test servers without providers run without it. In production the worker requires it.
  const registry = yield* Effect.serviceOption(ProviderRegistry.ProviderRegistry);
  const getProviders = Option.match(registry, {
    onNone: () => Effect.succeed([]),
    onSome: ({ getProviders }) => getProviders,
  });
  // Who came first decides: a run that somebody heard fail never switches, and the reverse. The
  // stored result says the same after a restart.
  const reported = new Set<RunId>();
  const switched = new Set<RunId>();
  const startedAt = yield* DateTime.now;
  // Settings that cannot be read leave the switch off.
  const readSettings = settings.getSettings.pipe(Effect.option, Effect.map(Option.getOrUndefined));
  const scope = yield* Effect.scope;
  const accounts = makeThreadAccounts({
    projections,
    projects: yield* ProjectStore.ProjectStoreV2,
    getSettings: readSettings,
    getProviders,
    ask: Effect.fnUntraced(function* (instanceId, cwd) {
      if (Option.isNone(registry)) return;
      yield* registry.value.refreshInstance(instanceId);
      if (cwd !== null)
        yield* registry.value.refreshWorkspaceSnapshot({ instanceId, cwd, scanCwd: cwd });
    }, Effect.forkIn(scope)),
  });

  const inGroup = (run: OrchestrationV2Run) =>
    readSettings.pipe(
      Effect.map(
        (current) =>
          current !== undefined && rolloverGroupOf(current, run.providerInstanceId) !== undefined,
      ),
    );

  /** Whether a parent already has the result of this run, or stopped waiting for it. */
  const parentIsDone = Effect.fnUntraced(function* (
    thread: OrchestrationV2AppThread,
    run: OrchestrationV2Run,
  ) {
    const { lineage, forkedFrom } = thread;
    const taskId =
      run.delegatedTaskId ?? (forkedFrom?.type === "node" ? forkedFrom.nodeId : undefined);
    if (
      lineage.relationshipToParent !== "subagent" ||
      lineage.parentThreadId === null ||
      taskId === undefined
    )
      return false;
    const parent = yield* projections
      .getThreadRecords(lineage.parentThreadId, ["subagents"], { subagentIds: [taskId] })
      .pipe(Effect.catchTags({ ProjectionStoreThreadNotFoundError: () => Effect.succeed(null) }));
    const task = parent?.subagents.find((candidate) => candidate.id === taskId);
    if (
      parent === null ||
      parent.thread.deletedAt !== null ||
      parent.thread.archivedAt !== null ||
      parent.thread.settledOverride === "settled" ||
      task?.origin !== "app_owned" ||
      task.cancelledRunId !== undefined ||
      task.completionDelivery?.state === "disposed"
    )
      return true;
    // A task that ended before this run was sent does not own it.
    return (
      task.result !== null &&
      !(task.completedAt !== null && DateTime.isLessThan(task.completedAt, run.requestedAt))
    );
  });

  /**
   * Whether a scheduled task was told that the chain failed. `reported` knows it for a run of this
   * server process. For an earlier run, only a task that still waits proves the opposite.
   */
  const taskIsDone = Effect.fnUntraced(function* (
    run: OrchestrationV2Run,
    chain: ReadonlyArray<OrchestrationV2Run>,
  ) {
    // By the run of each message: a scheduled prompt can join a turn that another one started.
    const { messages } = yield* projections.getThreadRecords(run.threadId, ["messages"], {
      messageRunIds: chain.map((row) => row.id),
      messageRoles: ["user"],
    });
    const scheduled = messages.filter((message) => message.scheduledTaskId !== undefined);
    if (scheduled.length === 0) return false;
    const rows = yield* sql<{ readonly status: string }>`
      SELECT last_run_status AS status FROM scheduled_tasks
      WHERE pending_outcome_message_id IN ${sql.in(scheduled.map((message) => message.id))}
    `.pipe(Effect.mapError((cause) => new ProjectionStore.ProjectionStoreSetupError({ cause })));
    if (rows.length > 0) return rows.some(({ status }) => status === "failed");
    return DateTime.isLessThan(run.completedAt ?? run.requestedAt, startedAt);
  });

  const evaluate = Effect.fn("InstanceRollover.evaluate")(function* (threadId?: ThreadId) {
    const current = yield* readSettings;
    if (current?.instanceRollover.enabled !== true || Option.isNone(registry)) return [];
    const now = yield* DateTime.now;
    const nowMs = DateTime.toEpochMillis(now);
    const limited = yield* projections.getLimitRecoveryCandidates({
      ...(threadId === undefined ? {} : { threadId }),
      // A refusal can name a reset that had passed, so `limitedSince` bounds the list instead.
      now: LONG_AGO,
      limitedSince: DateTime.subtract(now, { milliseconds: UNKNOWN_RESET_WATCH_MS }),
      autoResume: false,
      snooze: false,
      activeLimitsOnly: true,
    });
    const due: Array<DueSwitch> = [];
    for (const row of limited) {
      const endedAt = DateTime.toEpochMillis(row.latestRunCompletedAt ?? row.updatedAt);
      const resetAt = Date.parse(row.usageLimitResetAt ?? "");
      if (
        row.latestRunId === null ||
        reported.has(row.latestRunId) ||
        nowMs >= (resetAt > endedAt ? resetAt : endedAt + UNKNOWN_RESET_WATCH_MS) ||
        rolloverGroupOf(current, row.providerInstanceId) === undefined
      )
        continue;
      const { thread, runs, runtimeRequests } = yield* projections.getThreadRecords(
        row.id,
        ["runs", "runtimeRequests"],
        { latestRunLimit: RECENT_RUNS, runtimeRequestStatuses: ["pending"] },
      );
      const run = runs.find((candidate) => candidate.id === row.latestRunId);
      const group = run && rolloverGroupOf(current, run.providerInstanceId);
      if (run === undefined || group === undefined || runtimeRequests.length > 0) continue;
      const { unsent } = continuationsOf(run, runs);
      if (
        unsent.length >= MAX_UNSENT_CONTINUATIONS ||
        !mayRollOver({ thread, run, unsent, now: nowMs })
      )
        continue;
      const refusals = refusalsByRun(runs, yield* failuresOf(row.id, runs));
      const chain = continuedRuns(run, runs);
      if (nowMs >= watchedUntil(chain, refusals)) continue;
      const instanceId = switchTarget({
        run,
        runs,
        refusals,
        fits: yield* accounts.fitsOf(current, thread, group.instanceIds),
        now: nowMs,
      });
      if (instanceId === undefined) continue;
      const stopped = yield* Effect.findFirst([run, ...unsent], (candidate) =>
        projections.hasRunInterruptRequest(row.id, candidate.id),
      );
      if (
        Option.isSome(stopped) ||
        (yield* parentIsDone(thread, run)) ||
        (yield* taskIsDone(run, chain))
      )
        continue;
      due.push({ thread, run, instanceId, unsent: unsent.length });
    }
    return due.filter(({ run }) => !reported.has(run.id));
  });

  const failuresOf = (threadId: ThreadId, runs: ReadonlyArray<OrchestrationV2Run>) =>
    projections
      .getThreadRecords(threadId, ["turnItems"], {
        turnItemTypes: ["error"],
        turnItemStatuses: ["failed"],
        turnItemRunIds: runs.flatMap((run) => (run.status === "failed" ? [run.id] : [])),
      })
      .pipe(Effect.map(({ turnItems }) => turnItems));

  const goesOn = Effect.fn("InstanceRollover.goesOn")(function* (run: OrchestrationV2Run) {
    if (run.status !== "failed" || reported.has(run.id)) return false;
    const due = (yield* evaluate(run.threadId)).some((candidate) => candidate.run.id === run.id);
    if (due) return true;
    const { runs } = yield* projections.getThreadRecords(run.threadId, ["runs"], {
      latestRunLimit: RECENT_RUNS,
    });
    const { sent } = continuationsOf(run, runs);
    // A switch goes on also when the setting went off since. A person's Resume counts only in a group.
    if (switched.has(run.id) || sent.some(isSwitch)) return true;
    if (sent.length > 0 && (yield* inGroup(run))) return true;
    reported.add(run.id);
    return false;
  });

  const pauseWhileItGoesOn = Effect.fn("InstanceRollover.pauseWhileItGoesOn")(function* (
    run: OrchestrationV2Run,
  ) {
    const on = yield* goesOn(run);
    if (on) yield* Effect.sleep("5 seconds");
    return on;
  });

  const abandoned = Effect.gen(function* () {
    const runs: Array<OrchestrationV2Run> = [];
    for (const threadId of yield* projections.getRecoveryThreadIds("subagent-results", {
      includeDeleted: true,
    })) {
      const child = yield* projections
        .getThreadRecords(threadId, ["runs"], { latestRunLimit: RECENT_RUNS })
        .pipe(Effect.catchTags({ ProjectionStoreThreadNotFoundError: () => Effect.succeed(null) }));
      const run = child === null ? null : latestExecutedRun(child.runs);
      if (run === null || refusalOf(run, yield* failuresOf(threadId, [run])) === null) continue;
      if (!(yield* goesOn(run))) runs.push(run);
    }
    return runs;
  }).pipe(Effect.withSpan("InstanceRollover.abandoned"));

  const accept: InstanceRollover["Service"]["accept"] = Effect.fn("InstanceRollover.accept")(
    function* (command, projection, emit) {
      const run = projection.runs.find((row) => row.id === command.manualContinuationOfRunId);
      if (run === undefined) return { projection, continues: undefined };
      // A person's own Resume, and an agent's, goes ahead whatever the rule says. It takes over the
      // task too, unless somebody heard the failure already.
      if (command.creationSource !== "server") {
        const heard =
          reported.has(run.id) ||
          !(yield* inGroup(run)) ||
          (yield* parentIsDone(projection.thread, run));
        return { projection, continues: heard ? undefined : run.id };
      }
      const due = (yield* evaluate(run.threadId)).find((row) => row.run.id === run.id);
      const selection = command.modelSelection;
      if (
        due === undefined ||
        selection === undefined ||
        !modelSelectionsEqual(selection, {
          ...due.thread.modelSelection,
          instanceId: due.instanceId,
        })
      )
        return yield* new InstanceRolloverStaleError();
      switched.add(run.id);
      const occurredAt = yield* DateTime.now;
      const moved = new Map<RunId, OrchestrationV2Run>();
      for (const queued of projection.runs) {
        const message = projection.messages.find((row) => row.id === queued.userMessageId);
        if (
          queued.status !== "queued" ||
          queued.providerInstanceId !== run.providerInstanceId ||
          // The server's own deliveries follow the thread, or drain what their provider sent.
          message?.notification !== undefined ||
          message?.delegatedCompletion !== undefined
        )
          continue;
        const payload = {
          ...queued,
          providerInstanceId: selection.instanceId,
          modelSelection: { ...queued.modelSelection, instanceId: selection.instanceId },
        };
        moved.set(queued.id, payload);
        yield* emit({
          type: "run.updated",
          threadId: queued.threadId,
          runId: queued.id,
          providerInstanceId: selection.instanceId,
          occurredAt,
          payload,
        });
      }
      return {
        projection: {
          ...projection,
          runs: projection.runs.map((row) => moved.get(row.id) ?? row),
        },
        continues: run.id,
      };
    },
  );

  const resumeNotice: InstanceRollover["Service"]["resumeNotice"] = Effect.fn(
    "InstanceRollover.resumeNotice",
  )(function* (command, { runs, turnItems }) {
    const resumed = {
      source: { kind: "system" },
      outcome: "updated",
      summary: "Resumed thread",
    } as const;
    const run = runs.find((candidate) => candidate.id === command.manualContinuationOfRunId);
    const target = command.modelSelection?.instanceId;
    if (
      command.createdBy === "user" ||
      run === undefined ||
      target === undefined ||
      target === run.providerInstanceId
    )
      return resumed;
    const providers = yield* getProviders;
    const nameOf = (instanceId: ProviderInstanceId) =>
      providers.find((provider) => provider.instanceId === instanceId)?.displayName ?? instanceId;
    const refusal = refusalOf(run, turnItems);
    const fullUntil =
      refusal?.resetAt == null ? null : DateTime.formatIso(DateTime.makeUnsafe(refusal.resetAt));
    const notice = {
      from: nameOf(run.providerInstanceId),
      to: nameOf(target),
      ...(fullUntil === null ? {} : { fullUntil }),
    };
    return {
      ...resumed,
      source: { kind: "system", instanceRollover: notice },
      // For agents and clients that do not know the notice.
      summary: `${notice.from} is full${fullUntil === null ? "" : ` until ${fullUntil}`}. Continued on ${notice.to}.`,
    };
  });

  return InstanceRollover.of({
    accounts,
    due: evaluate(),
    goesOn,
    pauseWhileItGoesOn,
    abandoned,
    accept,
    refused: Effect.fn("InstanceRollover.refused")((runId) =>
      Effect.sync(() => void switched.delete(runId)),
    ),
    resumeNotice,
  });
});

export const layer = Layer.effect(InstanceRollover, make).pipe(Layer.provide(ProjectStore.layer));
