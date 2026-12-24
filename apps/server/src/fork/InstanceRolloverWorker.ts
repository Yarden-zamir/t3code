/**
 * Fork: continues a thread that hit a usage limit on the instance that `InstanceRollover` names.
 * It sends what Resume sends with another instance picked, so the Orchestrator's own check under
 * the thread lock lets one failed run continue at most once.
 */
import { CommandId, MessageId, type RunId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2Run } from "@t3tools/contracts/orchestrationV2";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { routineSpan } from "@t3tools/shared/observability";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";

import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import { affectsLimitRecovery } from "../orchestration-v2/UsageLimitRecoveryWorker.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as DueHint from "../scheduling/DueHint.ts";
import * as Scheduler from "../scheduling/Scheduler.ts";
import { forkParked } from "../serverActivation.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as InstanceRollover from "./InstanceRollover.ts";

/** A refused command is sent again with a new id this many times, then the run stays limited. */
const MAX_REFUSALS = 3;

const makeSweep = Effect.gen(function* () {
  const rollover = yield* InstanceRollover.InstanceRollover;
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const settings = yield* ServerSettings.ServerSettingsService;
  const registry = yield* Effect.serviceOption(ProviderRegistry.ProviderRegistry);
  const due = DueHint.make();
  const refusals = new Map<RunId, number>();
  /** Limited runs of delegated threads whose parents still wait for them. */
  const held = new Map<ThreadId, OrchestrationV2Run>();
  yield* forkParked(
    Stream.runForEach(orchestrator.streamReactorEvents("withTurnItems"), (event) =>
      affectsLimitRecovery(event) ? due.invalidate : Effect.void,
    ),
  );
  yield* forkParked(Stream.runForEach(settings.streamChanges, () => due.invalidate));
  if (Option.isSome(registry)) {
    yield* forkParked(Stream.runForEach(registry.value.streamChanges, () => due.invalidate));
  }

  const continueOn = Effect.fn("InstanceRolloverWorker.continueOn")(function* (
    { thread, run, unsent }: InstanceRollover.RolloverCandidate,
    instanceId: ProviderInstanceId,
  ) {
    const identity = `instance-rollover:${run.id}:${unsent}`;
    yield* threads.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make(`${identity}:${refusals.get(run.id) ?? 0}`),
      messageId: MessageId.make(identity),
      threadId: thread.id,
      manualContinuationOfRunId: run.id,
      modelSelection: { ...thread.modelSelection, instanceId },
      text: "",
      attachments: [],
      dispatchMode: { type: "start_immediately" },
      createdBy: "agent",
      creationSource: "server",
    });
  });

  /** Messages queued on the full instance would wait for its reset, so they move along. */
  const moveQueue = Effect.fn("InstanceRolloverWorker.moveQueue")(function* (
    { thread, run, runs }: InstanceRollover.RolloverCandidate,
    instanceId: ProviderInstanceId,
  ) {
    const queued = runs.filter(
      (candidate) =>
        candidate.status === "queued" && candidate.providerInstanceId === run.providerInstanceId,
    );
    if (queued.length === 0) return;
    const { messages } = yield* threads.getThreadRecords(thread.id, ["messages"], {
      messageIds: queued.map((candidate) => candidate.userMessageId),
    });
    for (const candidate of queued) {
      const message = messages.find((row) => row.id === candidate.userMessageId);
      // The server moves its own deliveries itself, and refuses an edit of a guest's words.
      if (
        message === undefined ||
        message.text.trim() === "" ||
        message.notification !== undefined ||
        message.delegatedCompletion !== undefined ||
        message.followsThreadSelection === true ||
        message.context?.guest !== undefined
      )
        continue;
      yield* threads.dispatch({
        type: "queued-run.edit",
        commandId: CommandId.make(`instance-rollover:queue:${run.id}:${candidate.id}`),
        threadId: thread.id,
        runId: candidate.id,
        text: message.text,
        modelSelection: { ...candidate.modelSelection, instanceId },
      });
    }
  });

  return Effect.fn("InstanceRolloverWorker.sweep", { attributes: routineSpan })(function* () {
    const nowMs = DateTime.toEpochMillis(yield* DateTime.now);
    if (yield* due.isIdle(nowMs)) return;
    const readVersion = yield* due.version;
    const candidates = yield* rollover.candidates;
    let acted = false;
    let wakeAt = Infinity;
    for (const candidate of candidates) {
      const { thread, run, decision } = candidate;
      if (candidate.delegated) held.set(thread.id, run);
      if (decision.type === "wait") {
        wakeAt = Math.min(wakeAt, decision.until);
        continue;
      }
      acted = true;
      const ids = { threadId: thread.id, runId: run.id, instanceId: decision.instanceId };
      yield* continueOn(candidate, decision.instanceId).pipe(
        Effect.andThen(Effect.logInfo("instance-rollover.continued", ids)),
        Effect.andThen(
          moveQueue(candidate, decision.instanceId).pipe(
            Effect.catchCause((cause) =>
              Effect.logWarning("instance-rollover.queue-not-moved", { ...ids, cause }),
            ),
          ),
        ),
        Effect.catchCause((cause) =>
          Effect.gen(function* () {
            const refused = (refusals.get(run.id) ?? 0) + 1;
            refusals.set(run.id, refused);
            if (refused >= MAX_REFUSALS) yield* rollover.giveUp(run.id);
            yield* Effect.logWarning("instance-rollover.refused", { ...ids, refused, cause });
          }),
        ),
      );
    }
    // A parent keeps waiting only while its child goes on by itself; otherwise it gets the result.
    for (const [threadId, run] of held) {
      if (yield* rollover.holds(run)) continue;
      held.delete(threadId);
      yield* threads
        .recoverDelegatedTask(threadId, { sourceRunId: run.id })
        .pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("instance-rollover.parent-not-updated", { threadId, cause }),
          ),
        );
    }
    if (acted) return;
    yield* due.record(readVersion, wakeAt, nowMs);
  });
});

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const sweep = yield* makeSweep;
    const scheduler = yield* Scheduler.Scheduler;
    yield* scheduler.register("instance-rollover", sweep());
  }),
).pipe(Layer.provide(InstanceRollover.layer));
