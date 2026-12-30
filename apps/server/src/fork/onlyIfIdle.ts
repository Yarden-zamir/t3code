import type { OrchestrationV2ServerCommand } from "@t3tools/contracts/orchestrationV2";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import { isUnreadSteer } from "../orchestration-v2/NotificationMailbox.ts";
import type { ProjectionStoreV2 } from "../orchestration-v2/ProjectionStore.ts";
import * as TerminalManager from "../terminal/Manager.ts";

/** Clients count these by `THREAD_NOT_IDLE_CODE`, and show the text of a single one. */
export const THREAD_NOT_IDLE_MESSAGE =
  "This thread works, has work or a message waiting, or asks something. It stays as it is.";

/**
 * Whether a program runs in a terminal of the thread. Archive closes them all, and settle those
 * that `hasActiveSubprocess` leaves out, so the last poll of the manager answers for them.
 */
const makeRunsProgram = Effect.gen(function* () {
  const terminals = yield* Effect.serviceOption(TerminalManager.TerminalManager);
  return Effect.fn("OnlyIfIdle.runsProgram")(function* (threadId: string) {
    // Without the manager nobody knows, so the thread counts as busy.
    if (Option.isNone(terminals)) return true;
    const { hasActiveSubprocess, listMetadata } = terminals.value;
    return (
      (yield* listMetadata).some(
        (terminal) => terminal.threadId === threadId && terminal.hasRunningSubprocess,
      ) || (yield* hasActiveSubprocess({ threadId }))
    );
  });
});

/**
 * Fork: refuses an archive or settle with `onlyIfIdle` while the thread has anything to lose. It
 * runs under the lock of the thread, so no message or run can come in between. An archive asks for
 * each side chat that it takes along too, and one busy side chat refuses the whole archive.
 */
export const makeRefuseBusy = Effect.fn("OnlyIfIdle.make")(function* (
  projections: Pick<ProjectionStoreV2["Service"], "getThreadShell" | "getThreadRecords">,
) {
  const runsProgram = yield* makeRunsProgram;
  return Effect.fn("OnlyIfIdle.refuseBusy")(function* (
    command: Pick<OrchestrationV2ServerCommand, "type"> & {
      readonly threadId: Parameters<ProjectionStoreV2["Service"]["getThreadShell"]>[0];
      readonly onlyIfIdle?: boolean | undefined;
    },
  ) {
    if (command.onlyIfIdle !== true) return;
    const shell = yield* projections.getThreadShell(command.threadId);
    if (
      shell === null ||
      // Every run that has not ended, and the ones that Stop holds in the queue.
      shell.handoffBlocked === true ||
      shell.activeRunId !== null ||
      shell.pendingRuntimeRequest !== null ||
      (shell.pendingGuestMessageCount ?? 0) > 0 ||
      (shell.pendingBackgroundTasks ?? []).length > 0 ||
      (shell.runningSubagentCount ?? 0) > 0 ||
      // It goes on by itself after a usage limit, and settle would turn that off.
      shell.limitRecovery?.autoResume === true ||
      (yield* runsProgram(command.threadId))
    )
      return yield* Effect.fail(THREAD_NOT_IDLE_MESSAGE);
    // What an ended run still has to start again: a message it did not read, and a result of a
    // subagent on its way.
    const [{ turnItems }, { runs }] = yield* Effect.all([
      projections.getThreadRecords(command.threadId, ["turnItems"], {
        turnItemTypes: ["user_message", "notification"],
        turnItemStatuses: ["pending"],
      }),
      projections.getThreadRecords(command.threadId, ["runs"], { delegatedDeliveriesOnly: true }),
    ]);
    if (
      turnItems.some(isUnreadSteer) ||
      runs.some(
        ({ delegatedCompletion }) =>
          delegatedCompletion?.disposition === "open" &&
          (delegatedCompletion.delivery?.taskIds.length ?? 0) > 0,
      )
    )
      return yield* Effect.fail(THREAD_NOT_IDLE_MESSAGE);
  });
});
