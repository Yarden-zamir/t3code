import { CommandId, ThreadId } from "@t3tools/contracts/baseSchemas";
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
