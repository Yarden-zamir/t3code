import { DesktopUpdateInstallCheckSchema } from "@t3tools/contracts/ipc";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import * as DesktopLifecycle from "../../app/DesktopLifecycle.ts";
import * as DesktopUpdates from "../../updates/DesktopUpdates.ts";
import * as IpcChannels from "../channels.ts";
import * as DesktopIpc from "../DesktopIpc.ts";

/** Fork: see apps/desktop/src/updates/forkUpdateInstall.ts. */
export const checkBeforeUpdateInstall = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.UPDATE_CHECK_BEFORE_INSTALL_CHANNEL,
  payload: Schema.UndefinedOr(Schema.Boolean),
  result: DesktopUpdateInstallCheckSchema,
  handler: Effect.fn("desktop.ipc.updates.checkBeforeInstall")(function* (automatic) {
    const updates = yield* DesktopUpdates.DesktopUpdates;
    return yield* updates.checkBeforeInstall(automatic);
  }),
});

/** Fork: Electron asks the keychain once per process, so another try is a restart of the app. */
export const retrySavedConnections = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.RETRY_SAVED_CONNECTIONS_CHANNEL,
  payload: Schema.Void,
  result: Schema.Void,
  handler: Effect.fn("desktop.ipc.updates.retrySavedConnections")(function* () {
    const lifecycle = yield* DesktopLifecycle.DesktopLifecycle;
    yield* lifecycle.relaunch("retry saved connections");
  }),
});
