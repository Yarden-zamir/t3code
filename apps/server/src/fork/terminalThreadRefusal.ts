import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { TERMINAL_THREAD_INSTANCE_ID } from "@t3tools/contracts/forkTerminalThreads";
import type { OrchestrationV2AppThread } from "@t3tools/contracts/orchestrationV2";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

/** Fork: text from a sender that nobody checked (a webhook) never goes into a terminal thread. */
export class ThreadManagementTerminalThreadRefusedError extends Schema.TaggedError<ThreadManagementTerminalThreadRefusedError>()(
  "ThreadManagementTerminalThreadRefusedError",
  {
    threadId: ThreadId,
  },
) {
  override get message(): string {
    return `Thread ${this.threadId} is a terminal thread, and this message would be typed into its shell.`;
  }
}

export const refuseTerminalThread = (
  input: { readonly threadId: ThreadId; readonly refuseTerminalThread?: boolean },
  thread: Pick<OrchestrationV2AppThread, "modelSelection">,
) =>
  input.refuseTerminalThread === true &&
  thread.modelSelection.instanceId === TERMINAL_THREAD_INSTANCE_ID
    ? Effect.fail(new ThreadManagementTerminalThreadRefusedError({ threadId: input.threadId }))
    : Effect.void;
