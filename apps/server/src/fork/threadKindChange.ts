import type { CommandId } from "@t3tools/contracts/baseSchemas";
import {
  changesThreadKind,
  THREAD_KIND_CHANGE_MESSAGE,
} from "@t3tools/contracts/forkTerminalThreads";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import * as Effect from "effect/Effect";

import { OrchestratorDispatchError } from "../orchestration-v2/Orchestrator.ts";

/**
 * Fork: every model selection that a command carries for an existing thread passes here: the
 * selection commands and the messages of users, agents, schedules and Settings edits.
 */
export const refuseThreadKindChange = (
  command: { readonly commandId: CommandId; readonly type: string },
  thread: { readonly providerInstanceId: string },
  selection: ModelSelection | undefined,
) =>
  selection !== undefined && changesThreadKind(thread, selection)
    ? Effect.fail(
        new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: THREAD_KIND_CHANGE_MESSAGE,
        }),
      )
    : Effect.void;
