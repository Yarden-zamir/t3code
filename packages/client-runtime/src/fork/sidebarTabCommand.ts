/** Fork: sends one change of the sidebar tabs to the machine that keeps them. */
import type { SidebarTabEdit } from "@t3tools/contracts/forkSidebarTabEdit";
import { FORK_WS_METHODS } from "@t3tools/contracts/forkRpc";
import * as Effect from "effect/Effect";
import type * as Atom from "effect/reactivity/Atom";
import { msg } from "gt-i18n";

import type * as EnvironmentRegistry from "../connection/registry.ts";
import * as EnvironmentSupervisor from "../connection/supervisor.ts";
import { translatableMessage } from "../errors/translatable.ts";
import {
  EnvironmentRpcUnavailableError,
  isLostTransportCause,
  openSessionNow,
  requestInSession,
} from "../rpc/client.ts";
import { createEnvironmentRpcCommand } from "../state/runtime.ts";

/**
 * It needs the session that is open now, and nothing sends it again later: by then, the user may
 * have changed the tabs on another device.
 */
const send = Effect.fn("EnvironmentCommands.editSidebarTabs")(function* (edit: SidebarTabEdit) {
  const { environmentId } = (yield* EnvironmentSupervisor.EnvironmentSupervisor).target;
  const session = yield* openSessionNow();
  const lost = new EnvironmentRpcUnavailableError({
    environmentId,
    outcomeUnknown: true,
    ...translatableMessage(msg("The connection dropped before this finished.")),
  });
  return yield* requestInSession(session, FORK_WS_METHODS.sidebarTabsEdit, edit).pipe(
    Effect.catchCauseIf(
      (cause) => isLostTransportCause(cause),
      () => Effect.fail(lost),
    ),
    Effect.timeoutOrElse({ duration: "10 seconds", orElse: () => Effect.fail(lost) }),
  );
});

export const createSidebarTabEditCommand = <R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry.EnvironmentRegistry | R, E>,
) =>
  createEnvironmentRpcCommand(runtime, {
    label: "environment-data:sidebar-tabs:edit",
    tag: FORK_WS_METHODS.sidebarTabsEdit,
    concurrency: { mode: "serial", key: ({ environmentId }) => environmentId },
    execute: send,
  });
