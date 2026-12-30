/** Fork: commands and checks that upstream does not have. `commands.ts` holds one line for each. */
import {
  ORCHESTRATION_V2_WS_METHODS,
  OrchestrationV2DispatchCommandError,
  type OrchestrationV2Command,
} from "@t3tools/contracts/orchestrationV2";
import {
  THREAD_GUARD_UNSUPPORTED_CODE,
  THREAD_OUTCOME_UNKNOWN_CODE,
} from "@t3tools/contracts/forkOnlyIfIdle";
import { msg } from "gt-i18n";
import * as Effect from "effect/Effect";

import * as EnvironmentSupervisor from "../connection/supervisor.ts";
import { translatableMessage } from "../errors/translatable.ts";
import {
  EnvironmentRpcUnavailableError,
  isLostTransportCause,
  openSessionNow,
  requestInSession,
} from "../rpc/client.ts";
import type { RpcSession } from "../rpc/session.ts";

/**
 * Every command with `onlyIfIdle` goes out here. It needs the session that is open now, whose
 * server says that it knows the field: it waits for no connection, and nothing sends it again
 * later, when neither is known.
 */
export const dispatchOnlyIfIdle = Effect.fn("EnvironmentCommands.dispatchOnlyIfIdle")(function* (
  command: OrchestrationV2Command,
  observe: ((session: RpcSession) => void) | undefined,
) {
  const { environmentId } = (yield* EnvironmentSupervisor.EnvironmentSupervisor).target;
  const session = yield* openSessionNow();
  const unavailable = (outcomeUnknown: boolean) =>
    new EnvironmentRpcUnavailableError({
      environmentId,
      ...(outcomeUnknown && { outcomeUnknown: true }),
      ...translatableMessage(msg("The connection dropped before this finished.")),
    });
  const config = yield* session.initialConfig.pipe(Effect.mapError(() => unavailable(false)));
  if (config.environment.capabilities.threadOnlyIfIdle !== true)
    return yield* new OrchestrationV2DispatchCommandError({
      commandId: command.commandId,
      commandType: command.type,
      message: "This machine needs a newer T3 Code.",
      code: THREAD_GUARD_UNSUPPORTED_CODE,
    });
  observe?.(session);
  return yield* requestInSession(
    session,
    ORCHESTRATION_V2_WS_METHODS.dispatchCommand,
    command,
  ).pipe(
    Effect.catchCauseIf(
      (cause) => isLostTransportCause(cause),
      () => Effect.fail(unavailable(true)),
    ),
  );
});

export const isGuarded = (command: OrchestrationV2Command) =>
  "onlyIfIdle" in command && command.onlyIfIdle === true;

/**
 * What a click changes about the place of a thread, and what its Undo sends. Everything else keeps
 * waiting: a rewind, for example, gives the text back to the composer when its answer comes.
 */
const BOUNDED: ReadonlySet<OrchestrationV2Command["type"]> = new Set([
  "thread.archive",
  "thread.unarchive",
  "thread.settle",
  "thread.unsettle",
  "thread.snooze",
  "thread.unsnooze",
  "thread.pin",
  "thread.unpin",
  "thread.pin.reorder",
  "thread.active.reorder",
]);

/**
 * Ends the wait for a server that took such a change and does not answer. The change then no longer
 * shows, the next command of the thread goes out, and the list of the server says what happened.
 * The time starts when the command goes out, and not while it waits behind another one.
 * The error is not "unavailable", because the outbox would send such a change again.
 */
export const boundAnswer = <A, E, R>(
  answer: Effect.Effect<A, E, R>,
  command: OrchestrationV2Command,
) =>
  BOUNDED.has(command.type)
    ? answer.pipe(
        Effect.timeoutOrElse({
          duration: "60 seconds",
          orElse: () => Effect.fail(noAnswer(command)),
        }),
      )
    : answer;

function noAnswer({ commandId, type }: OrchestrationV2Command) {
  const text = translatableMessage(
    msg("The machine did not answer. The change may still have happened."),
  );
  return Object.assign(
    new OrchestrationV2DispatchCommandError({
      commandId,
      commandType: type,
      message: text.message,
      code: THREAD_OUTCOME_UNKNOWN_CODE,
    }),
    { i18nMessage: text.i18nMessage },
  );
}
