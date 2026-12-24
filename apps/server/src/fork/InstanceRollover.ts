/**
 * Fork: which threads that stopped at a usage limit continue on an instance of their group. It
 * applies `instanceRolloverRule.ts` to the stored state. The worker only proposes: the
 * Orchestrator asks again under the thread lock, right before it accepts the continuation.
 */
import type { RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { rolloverGroupOf, unknownResetRetryAt } from "@t3tools/contracts/forkInstanceRollover";
import type {
  OrchestrationV2AppThread,
  OrchestrationV2Command,
  OrchestrationV2DomainEvent,
  OrchestrationV2Notification,
  OrchestrationV2Run,
  OrchestrationV2ThreadProjection,
} from "@t3tools/contracts/orchestrationV2";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { resolveProjectProviderInstanceEnabled } from "@t3tools/contracts/settings";
import { modelSelectionsEqual } from "@t3tools/shared/model";
import {
  latestExecutedRun,
  latestRootProviderFailure,
  usageLimitRecoveryResetAt,
} from "@t3tools/shared/orchestrationV2ThreadError";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";

import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import {
  decideRollover,
  firstUnknownRefusalAt,
  mayRollOver,
  type RolloverDecision,
  rolloverRefusals,
  unsentContinuations,
} from "./instanceRolloverRule.ts";

type MessageDispatch = Extract<OrchestrationV2Command, { readonly type: "message.dispatch" }>;

/** A crash loop cancels each continuation before it starts; after this many the thread waits. */
const MAX_UNSENT_CONTINUATIONS = 3;
/** The store lists active limits; from here on that is every limit, also one that has reset. */
const BEFORE_EVERY_LIMIT = DateTime.makeUnsafe("1900-01-01T00:00:00.000Z");
const FAILURES = { turnItemTypes: ["error"], turnItemStatuses: ["failed"] } as const;

export interface RolloverCandidate {
  readonly thread: OrchestrationV2AppThread;
  readonly run: OrchestrationV2Run;
  readonly decision: Exclude<RolloverDecision, { type: "nothing" }>;
  /** Continuations of this run that a restart cancelled before they started. */
  readonly unsent: number;
}

/** What the worker found is no longer so; nothing went wrong. */
export class InstanceRolloverStaleError extends Schema.TaggedError<InstanceRolloverStaleError>()(
  "InstanceRolloverStaleError",
  {},
) {
  override get message(): string {
    return "The thread no longer continues on this instance by itself.";
  }
}

type RunUpdated = Extract<OrchestrationV2DomainEvent, { readonly type: "run.updated" }>;
type DispatchProjection = Pick<OrchestrationV2ThreadProjection, "runs" | "messages">;

export class InstanceRollover extends Context.Service<
  InstanceRollover,
  {
    /** The limited threads that continue now, or wait for the first instance with room. */
    readonly candidates: Effect.Effect<
      ReadonlyArray<RolloverCandidate>,
      ProjectionStore.ProjectionStoreV2Error
    >;
    /** Whether the failed `run` still goes on by itself, so that nobody hears of a failure. */
    readonly holds: (
      run: OrchestrationV2Run,
    ) => Effect.Effect<boolean, ProjectionStore.ProjectionStoreV2Error>;
    /** Waits while `holds(run)`. False when it never did. */
    readonly awaitContinuation: (
      run: OrchestrationV2Run,
    ) => Effect.Effect<boolean, ProjectionStore.ProjectionStoreV2Error>;
    /** Delegated threads that ended at a limit and do not go on, while their task is open. */
    readonly abandoned: Effect.Effect<
      ReadonlyArray<OrchestrationV2Run>,
      ProjectionStore.ProjectionStoreV2Error
    >;
    /**
     * Checks a continuation of the worker under the thread lock, and moves the messages queued on
     * the full instance along. `continues` is the run whose delegated task the new run takes over.
     */
    readonly accept: <Projection extends DispatchProjection, E>(
      command: MessageDispatch,
      projection: Projection,
      emit: (event: Omit<RunUpdated, "id">) => Effect.Effect<unknown, E>,
    ) => Effect.Effect<
      { readonly projection: Projection; readonly continues: RunId | undefined },
      E | InstanceRolloverStaleError | ProjectionStore.ProjectionStoreV2Error
    >;
    /**
     * When the limited `run` is tried again: the time that clients show and a person can cancel.
     * In a group that is also so after a limit without a reset time.
     */
    readonly recoveryResetAt: (
      run: OrchestrationV2Run | null,
      projection: Pick<OrchestrationV2ThreadProjection, "runs" | "turnItems">,
    ) => Effect.Effect<string | null>;
    /** The timeline line of a resumed run, which tells when and to where the switch moved it. */
    readonly resumeNotice: (
      command: MessageDispatch,
      projection: Pick<OrchestrationV2ThreadProjection, "runs" | "turnItems">,
    ) => Effect.Effect<OrchestrationV2Notification>;
    /** The server refused to continue this run, so it ends as a limited run does without a group. */
    readonly giveUp: (runId: RunId) => Effect.Effect<void>;
  }
>()("t3/fork/InstanceRollover") {}

const make = Effect.gen(function* () {
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const settings = yield* ServerSettings.ServerSettingsService;
  // Test servers without providers run without it. In production the worker requires it.
  const registry = yield* Effect.serviceOption(ProviderRegistry.ProviderRegistry);
  const getProviders = Option.match(registry, {
    onNone: () => Effect.succeed([]),
    onSome: ({ getProviders }) => getProviders,
  });
  const refusedByServer = new Set<RunId>();
  // Settings that cannot be read leave the switch off.
  const readSettings = settings.getSettings.pipe(Effect.option, Effect.map(Option.getOrUndefined));

  /** "ended" when the parent already has the result of this run, or stopped waiting for it. */
  const parentTask = Effect.fnUntraced(function* (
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
      return "none";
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
      return "ended";
    if (task.result === null) return "waiting";
    // A task that ended before this run was sent does not own it.
    return task.completedAt !== null && DateTime.isLessThan(task.completedAt, run.requestedAt)
      ? "none"
      : "ended";
  });

  const evaluate = Effect.fn("InstanceRollover.evaluate")(function* (threadId?: ThreadId) {
    const current = yield* readSettings;
    if (current?.instanceRollover.enabled !== true || Option.isNone(registry)) return [];
    const now = yield* DateTime.now;
    const nowMs = DateTime.toEpochMillis(now);
    const limited = yield* projections.getLimitRecoveryCandidates({
      ...(threadId === undefined ? {} : { threadId }),
      now: BEFORE_EVERY_LIMIT,
      autoResume: false,
      snooze: false,
      activeLimitsOnly: true,
      includeMoved: true,
    });
    if (limited.length === 0) return [];
    const providers = yield* getProviders;
    const candidates: Array<RolloverCandidate> = [];
    for (const row of limited) {
      if (
        row.latestRunId === null ||
        refusedByServer.has(row.latestRunId) ||
        rolloverGroupOf(current, row.providerInstanceId) === undefined
      )
        continue;
      const { thread, runs, turnItems, runtimeRequests } = yield* projections.getThreadRecords(
        row.id,
        ["runs", "turnItems", "runtimeRequests"],
        { ...FAILURES, runtimeRequestStatuses: ["pending"] },
      );
      const run = runs.find((candidate) => candidate.id === row.latestRunId);
      if (run === undefined) continue;
      const group = rolloverGroupOf(current, run.providerInstanceId);
      const unsent = unsentContinuations(run, runs);
      if (
        group === undefined ||
        unsent.length >= MAX_UNSENT_CONTINUATIONS ||
        !mayRollOver({ thread, run, unsent, hasPendingRequest: runtimeRequests.length > 0 })
      )
        continue;
      const { model } = run.modelSelection;
      const snoozedUntil =
        thread.snoozedUntil == null ? 0 : DateTime.toEpochMillis(thread.snoozedUntil);
      const decided = decideRollover({
        group: group.instanceIds,
        present: run.providerInstanceId,
        model,
        refusals: rolloverRefusals(runs, turnItems, model),
        firstUnknownRefusalAt: firstUnknownRefusalAt(run, runs, turnItems),
        providers,
        isEnabled: (instanceId) =>
          resolveProjectProviderInstanceEnabled(current, thread.projectId, instanceId),
        // `mayRollOver` refused a recovery that a person switched off.
        armed: thread.limitRecovery?.runId === run.id,
        snoozedUntil,
        now: nowMs,
      });
      if (decided.type === "nothing") continue;
      const stopped = Option.isSome(
        yield* Effect.findFirst([run, ...unsent], (candidate) =>
          projections.hasRunInterruptRequest(thread.id, candidate.id),
        ),
      );
      if (stopped || (yield* parentTask(thread, run)) === "ended") continue;
      candidates.push({
        thread,
        run,
        // A snooze holds the thread, whoever has room.
        decision:
          snoozedUntil > nowMs
            ? {
                type: "wait",
                until: Math.max(snoozedUntil, decided.type === "wait" ? decided.until : 0),
              }
            : decided,
        unsent: unsent.length,
      });
    }
    return candidates;
  });

  const holds: InstanceRollover["Service"]["holds"] = Effect.fn("InstanceRollover.holds")(
    function* (run) {
      return (
        run.status === "failed" &&
        (yield* evaluate(run.threadId)).some((candidate) => candidate.run.id === run.id)
      );
    },
  );

  const awaitContinuation = Effect.fn("InstanceRollover.awaitContinuation")(function* (
    run: OrchestrationV2Run,
  ) {
    if (!(yield* holds(run))) return false;
    // Time, settings and provider reports end it as well as events do, so it asks again.
    yield* holds(run).pipe(
      Effect.delay("15 seconds"),
      Effect.repeat({ while: (goesOn) => goesOn, schedule: Schedule.forever }),
    );
    return true;
  });

  const abandoned = Effect.gen(function* () {
    const runs: Array<OrchestrationV2Run> = [];
    for (const threadId of yield* projections.getRecoveryThreadIds("subagent-results")) {
      const child = yield* projections
        .getThreadRecords(threadId, ["runs", "turnItems"], FAILURES)
        .pipe(Effect.catchTags({ ProjectionStoreThreadNotFoundError: () => Effect.succeed(null) }));
      const run = child === null ? null : latestExecutedRun(child.runs);
      if (
        run !== null &&
        latestRootProviderFailure(run, child?.turnItems ?? [])?.class === "usage_limit" &&
        !(yield* holds(run))
      )
        runs.push(run);
    }
    return runs;
  }).pipe(Effect.withSpan("InstanceRollover.abandoned"));

  const accept: InstanceRollover["Service"]["accept"] = Effect.fn("InstanceRollover.accept")(
    function* (command, projection, emit) {
      const run = projection.runs.find((row) => row.id === command.manualContinuationOfRunId);
      if (run === undefined) return { projection, continues: undefined };
      // A person's own Resume, and an agent's, goes ahead whatever the rule says.
      if (command.creationSource !== "server") {
        return { projection, continues: (yield* holds(run)) ? run.id : undefined };
      }
      const candidate = (yield* evaluate(run.threadId)).find((row) => row.run.id === run.id);
      const selection = command.modelSelection;
      if (
        candidate?.decision.type !== "continue" ||
        selection === undefined ||
        !modelSelectionsEqual(selection, {
          ...candidate.thread.modelSelection,
          instanceId: candidate.decision.instanceId,
        })
      )
        return yield* new InstanceRolloverStaleError();
      const occurredAt = yield* DateTime.now;
      const moved = new Map<RunId, OrchestrationV2Run>();
      for (const queued of projection.runs) {
        const message = projection.messages.find((row) => row.id === queued.userMessageId);
        if (
          queued.status !== "queued" ||
          queued.providerInstanceId !== run.providerInstanceId ||
          selection.instanceId === run.providerInstanceId ||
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

  const recoveryResetAt: InstanceRollover["Service"]["recoveryResetAt"] = Effect.fn(
    "InstanceRollover.recoveryResetAt",
  )(function* (run, { runs, turnItems }) {
    const resetAt = usageLimitRecoveryResetAt(run, runs, turnItems);
    if (run === null || resetAt !== null) return resetAt;
    const current = yield* readSettings;
    return current !== undefined && rolloverGroupOf(current, run.providerInstanceId) !== undefined
      ? unknownResetRetryAt(run.completedAt ?? run.requestedAt)
      : null;
  });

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
    const refusal = rolloverRefusals(runs, turnItems, run.modelSelection.model).get(
      run.providerInstanceId,
    );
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
    resumeNotice,
    candidates: evaluate(),
    holds,
    awaitContinuation,
    abandoned,
    accept,
    recoveryResetAt,
    giveUp: Effect.fn("InstanceRollover.giveUp")((runId) =>
      Effect.sync(() => void refusedByServer.add(runId)),
    ),
  });
});

export const layer = Layer.effect(InstanceRollover, make);
