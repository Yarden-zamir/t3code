import { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Schema from "effect/Schema";

/** Fork: see `ThreadManagementSendInput.refuseTerminalThread`. */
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
