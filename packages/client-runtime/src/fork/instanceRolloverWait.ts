import { rolloverGroupOf, unknownResetRetryAt } from "@t3tools/contracts/forkInstanceRollover";
import type { ServerSettings } from "@t3tools/contracts/settings";
import * as DateTime from "effect/DateTime";

import type { EnvironmentThreadShell } from "../state/models.ts";

/** The server gives a thread up this long after its reset, unless a person asked for it. */
const OVERDUE_MS = 24 * 60 * 60 * 1000;

/**
 * Fork: a limited thread whose instance is in a group resumes by itself, with nothing stored about
 * it. Its usage-limit notice then reads as with auto-resume on, so a person sees when, and can
 * cancel. A choice that a person made is stored, and shows as it is.
 */
export function withRolloverRecovery<Thread extends EnvironmentThreadShell | null>(
  thread: Thread,
  settings: Pick<ServerSettings, "instanceRollover" | "providerInstances"> | null | undefined,
  nowMs: number,
): Thread {
  const run = thread?.latestRun;
  if (
    thread === null ||
    settings == null ||
    run == null ||
    thread.runtime?.status !== "failed" ||
    thread.runtime.lastErrorClass !== "usage_limit" ||
    thread.limitRecovery?.runId === run.runId ||
    rolloverGroupOf(settings, thread.modelSelection.instanceId) === undefined
  )
    return thread;
  const stoppedAt = DateTime.makeUnsafe(run.completedAt ?? run.requestedAt ?? thread.updatedAt);
  // The server compares the text of the reset, so the reported one stays as it is.
  const reported = thread.runtime.usageLimitResetAt ?? "";
  const resetAt =
    Date.parse(reported) > DateTime.toEpochMillis(stoppedAt)
      ? reported
      : unknownResetRetryAt(stoppedAt);
  if (nowMs >= Date.parse(resetAt) + OVERDUE_MS) return thread;
  return {
    ...thread,
    limitRecovery: { runId: run.runId, resetAt, autoResume: true, snooze: false },
  };
}
