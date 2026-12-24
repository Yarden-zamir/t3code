import type { CommandId } from "@t3tools/contracts/baseSchemas";
import {
  changesThreadKind,
  THREAD_KIND_CHANGE_MESSAGE,
} from "@t3tools/contracts/forkTerminalThreads";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import * as Effect from "effect/Effect";

interface Command {
  readonly commandId: CommandId;
  readonly type: string;
}

/**
 * Fork: every model selection that a command carries for an existing thread passes here: the
 * selection commands and the messages of users, agents, schedules and Settings edits.
 */
export const makeRefuseThreadKindChange =
  <E>(refusal: (command: Command, cause: string) => E) =>
  (
    command: Command,
    thread: { readonly providerInstanceId: string },
    selection: ModelSelection | undefined,
  ) =>
    selection !== undefined && changesThreadKind(thread, selection)
      ? Effect.fail(refusal(command, THREAD_KIND_CHANGE_MESSAGE))
      : Effect.void;
