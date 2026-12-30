import { CommandId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

/** An earlier wake for the same pull request still waits in the thread's queue. */
export class OrchestratorPullRequestWakeHeldError extends Schema.TaggedError<OrchestratorPullRequestWakeHeldError>()(
  "OrchestratorPullRequestWakeHeldError",
  { commandId: CommandId, threadId: ThreadId },
) {
  override get message(): string {
    return "An earlier wake for this pull request still waits in the queue.";
  }
}

/** An earlier issue watch wake still waits in the thread's queue. */
export class OrchestratorIssueWakeHeldError extends Schema.TaggedError<OrchestratorIssueWakeHeldError>()(
  "OrchestratorIssueWakeHeldError",
  { commandId: CommandId, threadId: ThreadId },
) {
  override get message(): string {
    return "An earlier issue watch wake still waits in the queue.";
  }
}

export const isWakeHeldError = Schema.is(OrchestratorPullRequestWakeHeldError);
export const isIssueWakeHeldError = Schema.is(OrchestratorIssueWakeHeldError);

/** A held wake is expected while the thread works: the next sweep reads the pull request again. */
export const logWakeFailure =
  (message: string, fields: Record<string, unknown>) =>
  <E>(cause: Cause.Cause<E>): Effect.Effect<void> => {
    if (Cause.hasInterruptsOnly(cause)) return Effect.interrupt;
    return Option.exists(Cause.findErrorOption(cause), isWakeHeldError)
      ? Effect.logDebug("pull request watch wake held behind a queued wake", fields)
      : Effect.logWarning(message, { ...fields, cause });
  };
