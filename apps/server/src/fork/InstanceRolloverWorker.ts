/**
 * Fork: continues a thread that hit a usage limit on the instance that `InstanceRollover` names.
 * It sends what Resume sends with that instance picked. The Orchestrator checks it again under the
 * thread lock, so one failed run continues at most once, and never against what a person did.
 */
import { CommandId, MessageId, type RunId } from "@t3tools/contracts/baseSchemas";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { routineSpan } from "@t3tools/shared/observability";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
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
import { ROLLOVER_MESSAGE_PREFIX } from "./instanceRolloverRule.ts";

/** A refused command is sent again with a new id this many times, then the run stays limited. */
const MAX_REFUSALS = 3;

const isDispatchError = Schema.is(Orchestrator.OrchestratorDispatchError);
const isStale = Schema.is(InstanceRollover.InstanceRolloverStaleError);
const isStaleCause = <E>(cause: Cause.Cause<E>) =>
  Option.exists(
    Cause.findErrorOption(cause),
    (error) => isDispatchError(error) && isStale(error.cause),
  );

const makeSweep = Effect.gen(function* () {
  const rollover = yield* InstanceRollover.InstanceRollover;
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const settings = yield* ServerSettings.ServerSettingsService;
  const registry = yield* ProviderRegistry.ProviderRegistry;
  const due = DueHint.make();
  const refusals = new Map<RunId, number>();
  /** The setting is off and every parent that waited because of it was told. */
  let off = false;
  yield* forkParked(
    Stream.runForEach(orchestrator.streamReactorEvents("withTurnItems"), (event) =>
      affectsLimitRecovery(event) ? due.invalidate : Effect.void,
    ),
  );
  yield* forkParked(Stream.runForEach(settings.streamChanges, () => due.invalidate));
  yield* forkParked(Stream.runForEach(registry.streamChanges, () => due.invalidate));

  const continueOn = Effect.fn("InstanceRolloverWorker.continueOn")(function* (
    { thread, run, unsent }: InstanceRollover.RolloverCandidate,
    instanceId: ProviderInstanceId,
    nowMs: number,
  ) {
    const messageId = `${ROLLOVER_MESSAGE_PREFIX}${run.id}:${unsent}`;
    yield* threads.dispatch({
      type: "message.dispatch",
      // A refused id stays refused, and a later sweep can be right again.
      commandId: CommandId.make(`${messageId}:${nowMs}`),
      messageId: MessageId.make(messageId),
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

  return Effect.fn("InstanceRolloverWorker.sweep", { attributes: routineSpan })(function* () {
    const nowMs = DateTime.toEpochMillis(yield* DateTime.now);
    if (yield* due.isIdle(nowMs)) return;
    const readVersion = yield* due.version;
    const { enabled } = (yield* settings.getSettings).instanceRollover;
    if (!enabled && off) return yield* due.record(readVersion, Infinity, nowMs);
    const candidates = yield* rollover.candidates;
    let acted = false;
    let wakeAt = Infinity;
    for (const candidate of candidates) {
      const { thread, run, decision } = candidate;
      if (decision.type === "wait") {
        wakeAt = Math.min(wakeAt, decision.until);
        continue;
      }
      acted = true;
      const ids = { threadId: thread.id, runId: run.id, instanceId: decision.instanceId };
      yield* continueOn(candidate, decision.instanceId, nowMs).pipe(
        Effect.andThen(Effect.logInfo("instance-rollover.continued", ids)),
        Effect.catchCause((cause) =>
          Effect.gen(function* () {
            if (isStaleCause(cause)) return;
            const refused = (refusals.get(run.id) ?? 0) + 1;
            refusals.set(run.id, refused);
            if (refused >= MAX_REFUSALS) yield* rollover.giveUp(run.id);
            yield* Effect.logWarning("instance-rollover.refused", { ...ids, refused, cause });
          }),
        ),
      );
    }
    // The stored tasks name the parents that wait, so a restart or a changed setting loses none.
    for (const run of yield* rollover.abandoned) {
      yield* threads
        .recoverDelegatedTask(run.threadId, { sourceRunId: run.id })
        .pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("instance-rollover.parent-not-updated", { runId: run.id, cause }),
          ),
        );
    }
    off = !enabled;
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
