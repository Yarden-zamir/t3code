import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  THREAD_CUSTOM_SHELL_CODE,
  THREAD_NOT_IDLE_CODE,
  THREAD_OPEN_COMMAND_CODE,
} from "@t3tools/contracts/forkOnlyIfIdle";
import type { OrchestrationV2ServerCommand } from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import { isUnreadSteer } from "../orchestration-v2/NotificationMailbox.ts";
import type { ProjectionStoreV2 } from "../orchestration-v2/ProjectionStore.ts";
import { limitRecoveryCommand } from "../orchestration-v2/usageLimitRecovery.ts";
import type { ServerSettingsService } from "../serverSettings.ts";
import * as TerminalManager from "../terminal/Manager.ts";

/** Clients count these by `THREAD_NOT_IDLE_CODE`, and show the text of a single one. */
export const THREAD_NOT_IDLE_MESSAGE =
  "This thread works, has work or a message waiting, or asks something. It stays as it is.";

export const CUSTOM_SHELL_MESSAGE =
  "A terminal of this thread uses a custom shell, so T3 Code cannot see whether something runs in it. The thread stays as it is.";

export const OPEN_COMMAND_MESSAGE =
  "A command may still be waiting in a terminal of this thread. Close or restart that terminal to include the thread. It stays as it is.";

const MESSAGES = {
  program: THREAD_NOT_IDLE_MESSAGE,
  openCommand: OPEN_COMMAND_MESSAGE,
  customShell: CUSTOM_SHELL_MESSAGE,
};

const CODES = new Map([
  [THREAD_NOT_IDLE_MESSAGE, THREAD_NOT_IDLE_CODE],
  [OPEN_COMMAND_MESSAGE, THREAD_OPEN_COMMAND_CODE],
  [CUSTOM_SHELL_MESSAGE, THREAD_CUSTOM_SHELL_CODE],
]);

/** The `code` of a refusal, by its text. */
export const guardRefusalCode = (detail: string | undefined) => CODES.get(detail ?? "");

/**
 * Fork: refuses an archive or settle with `onlyIfIdle` while the thread has anything to lose. It
 * runs under the lock of the thread, so no message or run can come in between. An archive asks for
 * each side chat that it takes along too, and one busy side chat refuses the whole archive.
 */
export const makeRefuseBusy = Effect.fn("OnlyIfIdle.make")(function* (
  projections: Pick<
    ProjectionStoreV2["Service"],
    "getThreadShell" | "getThreadRecords" | "getLimitRecoveryCandidates" | "hasRunInterruptRequest"
  >,
  settings: Pick<ServerSettingsService["Service"], "getSettings">,
) {
  const terminals = yield* Effect.serviceOption(TerminalManager.TerminalManager);
  // Without the manager nobody knows, so the thread counts as busy.
  const mayRunProgram = (threadId: ThreadId) =>
    Option.isNone(terminals)
      ? Effect.succeed("program" as const)
      : terminals.value.forkMayRunProgram({ threadId });

  /**
   * Whether the thread goes on by itself after the usage limit that ended its last run: settle and
   * archive would end that. The recovery worker can still have to arm it, as in auto-settle.
   */
  const resumesAfterLimit = Effect.fn("OnlyIfIdle.resumesAfterLimit")(function* (
    threadId: ThreadId,
  ) {
    const { autoResumeLimitedThreads: autoResume, snoozeLimitedThreads: snooze } =
      yield* settings.getSettings;
    const now = yield* DateTime.now;
    const [candidate] = yield* projections.getLimitRecoveryCandidates({
      threadId,
      now,
      autoResume,
      snooze,
      includePendingResumes: true,
    });
    if (candidate === undefined) return false;
    const armed = candidate.limitRecovery;
    if (
      armed?.autoResume === true &&
      armed.runId === candidate.latestRunId &&
      armed.resetAt === candidate.usageLimitResetAt
    )
      return true;
    const next = limitRecoveryCommand(candidate, autoResume, DateTime.toEpochMillis(now), snooze);
    return (
      next?.type === "thread.metadata.update" &&
      next.limitRecovery?.autoResume === true &&
      !(yield* projections.hasRunInterruptRequest(threadId, next.limitRecovery.runId))
    );
  });

  return Effect.fn("OnlyIfIdle.refuseBusy")(function* (
    command: Pick<OrchestrationV2ServerCommand, "type"> & {
      readonly threadId: ThreadId;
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
      (yield* resumesAfterLimit(command.threadId))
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
    // The dearest question comes last, because it can look at every process of the host.
    const program = yield* mayRunProgram(command.threadId);
    if (program !== false) return yield* Effect.fail(MESSAGES[program]);
  });
});
