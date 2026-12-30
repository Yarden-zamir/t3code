/**
 * Fork: `onlyIfIdle` of `thread.archive` and `thread.settle`, for an action on many threads. The
 * client chose the threads a while ago, so the server looks again and refuses one that has work.
 */
import * as Schema from "effect/Schema";

export const OnlyIfIdle = Schema.Struct({
  /**
   * Refuses the command while the thread, or a side chat that it takes along, works, has work or a
   * message waiting, or asks something. Older servers drop the field and end that work, so a
   * client sends such a command only to a server with the `threadOnlyIfIdle` capability.
   */
  onlyIfIdle: Schema.optional(Schema.Boolean),
});
export type OnlyIfIdle = typeof OnlyIfIdle.Type;

/** The `code` of the refusal. */
export const THREAD_NOT_IDLE_CODE = "thread_not_idle";
/** The `code` when a terminal has a custom shell, which can be the program itself. */
export const THREAD_CUSTOM_SHELL_CODE = "thread_custom_shell";
/** The `code` when a shell reported the start of a command and never its end. */
export const THREAD_OPEN_COMMAND_CODE = "thread_open_command";
/** The `code` when a client does not send the command, because the server would drop the field. */
export const THREAD_GUARD_UNSUPPORTED_CODE = "thread_guard_unsupported";
/** The `code` when a server took the command and did not answer: it can have changed the thread. */
export const THREAD_OUTCOME_UNKNOWN_CODE = "thread_outcome_unknown";
