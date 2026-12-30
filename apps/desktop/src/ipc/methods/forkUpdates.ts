import { DesktopUpdateInstallCheckSchema } from "@t3tools/contracts/forkTerminalThreads";
import { DesktopUpdateActionResultSchema } from "@t3tools/contracts/ipc";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import * as DesktopConnectionCatalogStore from "../../app/DesktopConnectionCatalogStore.ts";
import * as DesktopLifecycle from "../../app/DesktopLifecycle.ts";
import * as DesktopUpdates from "../../updates/DesktopUpdates.ts";
import * as IpcChannels from "../channels.ts";
import * as DesktopIpc from "../DesktopIpc.ts";

/** Fork: see apps/desktop/src/updates/forkUpdateInstall.ts. */
const checkBeforeUpdateInstall = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.UPDATE_CHECK_BEFORE_INSTALL_CHANNEL,
  payload: Schema.UndefinedOr(Schema.Boolean),
  result: DesktopUpdateInstallCheckSchema,
  handler: Effect.fn("desktop.ipc.updates.checkBeforeInstall")(function* (automatic) {
    const updates = yield* DesktopUpdates.DesktopUpdates;
    return yield* updates.checkBeforeInstall(automatic);
  }),
});

/** Fork: nobody clicked this install, so it never downloads and never waits. */
const installUpdateUnattended = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.UPDATE_INSTALL_UNATTENDED_CHANNEL,
  payload: Schema.String,
  result: DesktopUpdateActionResultSchema,
  handler: Effect.fn("desktop.ipc.updates.installUnattended")(function* (version) {
    const updates = yield* DesktopUpdates.DesktopUpdates;
    return yield* updates.installUnattended(version);
  }),
});

/**
 * Fork: the ways out of a list of connections that did not load. Electron asks the keychain once per
 * process, so another try is a restart of the app.
 */
const recoverSavedConnections = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.RECOVER_SAVED_CONNECTIONS_CHANNEL,
  payload: Schema.Literals(["restart", "new-list"]),
  result: Schema.Literals(["ready", "denied", "failed"]),
  handler: Effect.fn("desktop.ipc.updates.recoverSavedConnections")(function* (way) {
    if (way === "new-list") {
      return yield* (yield* DesktopConnectionCatalogStore.DesktopConnectionCatalogStore).startNew;
    }
    yield* (yield* DesktopLifecycle.DesktopLifecycle).relaunch("retry saved connections");
    return "ready";
  }),
});

export const handleForkUpdates = (ipc: DesktopIpc.DesktopIpc["Service"]) =>
  Effect.all(
    [
      ipc.handle(checkBeforeUpdateInstall),
      ipc.handle(installUpdateUnattended),
      ipc.handle(recoverSavedConnections),
    ],
    { discard: true },
  );
