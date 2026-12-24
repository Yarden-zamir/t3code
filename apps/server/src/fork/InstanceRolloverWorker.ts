/**
 * Fork: switches a thread that hit a usage limit to the instance that `InstanceRollover` names. It
 * sends what Resume sends with that instance picked. The Orchestrator checks it again under the
 * thread lock, so one failed run continues at most once, and never against what a person did.
 */
import { CommandId, MessageId, type RunId } from "@t3tools/contracts/baseSchemas";
import { routineSpan } from "@t3tools/shared/observability";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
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

/** Room comes with time, not only with an event, so a sweep follows at least this often. */
const LOOK_AGAIN_MS = 60_000;
const MAX_PAUSE_MS = 5 * 60_000;

const makeSweep = Effect.gen(function* () {
  const rollover = yield* InstanceRollover.InstanceRollover;
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const settings = yield* ServerSettings.ServerSettingsService;
  const registry = yield* ProviderRegistry.ProviderRegistry;
  const hint = DueHint.make();
  const pauses = new Map<RunId, { readonly ms: number; readonly until: number }>();
  /** The setting is off and every parent that waited because of it was told. */
  let off = false;
  yield* forkParked(
    Stream.runForEach(orchestrator.streamReactorEvents("withTurnItems"), (event) =>
      affectsLimitRecovery(event) ? hint.invalidate : Effect.void,
    ),
  );
  yield* forkParked(Stream.runForEach(settings.streamChanges, () => hint.invalidate));
  yield* forkParked(Stream.runForEach(registry.streamChanges, () => hint.invalidate));

  const sendSwitch = Effect.fn("InstanceRolloverWorker.sendSwitch")(function* (
    { thread, run, instanceId, unsent }: InstanceRollover.DueSwitch,
    nowMs: number,
  ) {
    const messageId = `${ROLLOVER_MESSAGE_PREFIX}${run.id}:${unsent}`;
    const ids = { threadId: thread.id, runId: run.id, instanceId };
    yield* threads
      .dispatch({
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
      })
      .pipe(
        Effect.andThen(Effect.logInfo("instance-rollover.switched", ids)),
        Effect.tap(() => Effect.sync(() => pauses.delete(run.id))),
        Effect.catchCause((cause) =>
          Effect.gen(function* () {
            yield* rollover.refused(run.id);
            const ms = Math.min((pauses.get(run.id)?.ms ?? 5_000) * 2, MAX_PAUSE_MS);
            pauses.set(run.id, { ms, until: nowMs + ms });
            yield* Effect.logWarning("instance-rollover.refused", { ...ids, cause });
          }),
        ),
      );
  });

  return Effect.fn("InstanceRolloverWorker.sweep", { attributes: routineSpan })(function* () {
    const nowMs = DateTime.toEpochMillis(yield* DateTime.now);
    if (yield* hint.isIdle(nowMs)) return;
    const readVersion = yield* hint.version;
    const { enabled } = (yield* settings.getSettings).instanceRollover;
    if (!enabled && off) return yield* hint.record(readVersion, Infinity, nowMs);
    for (const due of yield* rollover.due) {
      if (nowMs >= (pauses.get(due.run.id)?.until ?? 0)) yield* sendSwitch(due, nowMs);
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
    const retries = [...pauses.values()].flatMap(({ until }) => (until > nowMs ? [until] : []));
    const wakeAt = Math.min(nowMs + LOOK_AGAIN_MS, ...retries);
    yield* hint.record(readVersion, wakeAt, nowMs);
  });
});

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const sweep = yield* makeSweep;
    const scheduler = yield* Scheduler.Scheduler;
    yield* scheduler.register("instance-rollover", sweep());
  }),
).pipe(Layer.provide(InstanceRollover.layer));
