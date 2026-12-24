/**
 * Fork: which threads that stopped at a usage limit continue on another provider instance. It
 * applies `instanceRolloverRule.ts`. The rollover worker, upstream's limit recovery and the
 * Orchestrator ask this service, so all three agree about a thread.
 */
import type { RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { rolloverGroupOf } from "@t3tools/contracts/forkInstanceRollover";
import type {
  OrchestrationV2AppThread,
  OrchestrationV2Command,
  OrchestrationV2Notification,
  OrchestrationV2Run,
  OrchestrationV2ThreadProjection,
} from "@t3tools/contracts/orchestrationV2";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { resolveProjectProviderInstanceEnabled } from "@t3tools/contracts/settings";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import {
  decideRollover,
  mayRollOver,
  type RolloverDecision,
  rolloverRefusals,
  rolloverSnoozeEnd,
  unsentContinuations,
} from "./instanceRolloverRule.ts";

type MessageDispatch = Extract<OrchestrationV2Command, { readonly type: "message.dispatch" }>;

/** A crash loop cancels each continuation before it starts; after this many the thread waits. */
const MAX_UNSENT_CONTINUATIONS = 3;

export interface RolloverCandidate {
  readonly thread: OrchestrationV2AppThread;
  readonly run: OrchestrationV2Run;
  readonly runs: ReadonlyArray<OrchestrationV2Run>;
  readonly decision: Exclude<RolloverDecision, { type: "nothing" }>;
  /** Continuations of this run that a restart cancelled before they started. */
  readonly unsent: number;
  /** A delegated task of a parent thread waits for this run. */
  readonly delegated: boolean;
}

export class InstanceRollover extends Context.Service<
  InstanceRollover,
  {
    /** The limited threads that switch now, or wait for the first instance with room. */
    readonly candidates: Effect.Effect<
      ReadonlyArray<RolloverCandidate>,
      ProjectionStore.ProjectionStoreV2Error
    >;
    /**
     * Whether the failed `run` still goes on by itself, so that its parent hears of no failure:
     * the switch continues it, or upstream's recovery does at the reset of its own instance.
     */
    readonly holds: (
      run: OrchestrationV2Run,
    ) => Effect.Effect<boolean, ProjectionStore.ProjectionStoreV2Error>;
    /**
     * The run that `command` continues while its parent still waits for it. The new run takes over
     * the delegated task of that run.
     */
    readonly continuedRun: (
      command: Pick<MessageDispatch, "manualContinuationOfRunId" | "usageLimitContinuationOfRunId">,
      runs: ReadonlyArray<OrchestrationV2Run>,
    ) => Effect.Effect<RunId | undefined, ProjectionStore.ProjectionStoreV2Error>;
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
  const registry = yield* Effect.serviceOption(ProviderRegistry.ProviderRegistry);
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
      now,
      autoResume: false,
      snooze: false,
      activeLimitsOnly: true,
      includeMoved: true,
    });
    if (limited.length === 0) return [];
    const providers = yield* registry.value.getProviders;
    const candidates: Array<RolloverCandidate> = [];
    for (const row of limited) {
      if (row.latestRunId === null || refusedByServer.has(row.latestRunId)) continue;
      const { thread, runs, turnItems, runtimeRequests } = yield* projections.getThreadRecords(
        row.id,
        ["runs", "turnItems", "runtimeRequests"],
        {
          turnItemTypes: ["error"],
          turnItemStatuses: ["failed"],
          runtimeRequestStatuses: ["pending"],
        },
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
      const decided = decideRollover({
        group: group.instanceIds,
        present: run.providerInstanceId,
        model,
        refusals: rolloverRefusals(runs, turnItems, model),
        providers,
        isEnabled: (instanceId) =>
          resolveProjectProviderInstanceEnabled(current, thread.projectId, instanceId),
        now: nowMs,
      });
      if (decided.type === "nothing") continue;
      const stopped = Option.isSome(
        yield* Effect.findFirst([run, ...unsent], (candidate) =>
          projections.hasRunInterruptRequest(thread.id, candidate.id),
        ),
      );
      const parent = yield* parentTask(thread, run);
      if (stopped || parent === "ended") continue;
      const snoozeEnd = rolloverSnoozeEnd(thread, nowMs);
      candidates.push({
        thread,
        run,
        runs,
        decision:
          snoozeEnd === null
            ? decided
            : {
                type: "wait",
                until: decided.type === "wait" ? Math.max(decided.until, snoozeEnd) : snoozeEnd,
              },
        unsent: unsent.length,
        delegated: parent === "waiting",
      });
    }
    return candidates;
  });

  const holds: InstanceRollover["Service"]["holds"] = Effect.fn("InstanceRollover.holds")(
    function* (run) {
      if (run.status !== "failed") return false;
      const current = yield* readSettings;
      if (current === undefined || rolloverGroupOf(current, run.providerInstanceId) === undefined)
        return false;
      if ((yield* evaluate(run.threadId)).some((candidate) => candidate.run.id === run.id))
        return true;
      // Its own instance has room first: the armed recovery of upstream continues the run.
      const armed = yield* projections.getLimitRecoveryCandidates({
        threadId: run.threadId,
        now: yield* DateTime.now,
        autoResume: false,
        snooze: false,
        includePendingResumes: true,
      });
      return armed.some(
        (row) =>
          row.latestRunId === run.id &&
          row.limitRecovery?.runId === run.id &&
          row.limitRecovery.autoResume,
      );
    },
  );

  const continuedRun: InstanceRollover["Service"]["continuedRun"] = Effect.fn(
    "InstanceRollover.continuedRun",
  )(function* (command, runs) {
    const runId = command.manualContinuationOfRunId ?? command.usageLimitContinuationOfRunId;
    const run = runId === undefined ? undefined : runs.find((candidate) => candidate.id === runId);
    return run !== undefined && (yield* holds(run)) ? run.id : undefined;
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
      target === run.providerInstanceId ||
      Option.isNone(registry)
    )
      return resumed;
    const providers = yield* registry.value.getProviders;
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
    continuedRun,
    giveUp: Effect.fn("InstanceRollover.giveUp")((runId) =>
      Effect.sync(() => void refusedByServer.add(runId)),
    ),
  });
});

export const layer = Layer.effect(InstanceRollover, make);
