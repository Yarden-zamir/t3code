import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import * as DesktopLifecycle from "../../app/DesktopLifecycle.ts";
import * as IpcChannels from "../channels.ts";
import * as DesktopIpc from "../DesktopIpc.ts";
import { reportBrowserCapture } from "./forkBrowserCapture.ts";
import { checkBeforeUpdateInstall } from "./forkUpdates.ts";
import { kitshnDeviceRequest } from "./kitshnDevice.ts";

/** Fork: Electron asks the keychain once per process, so another try is a restart of the app. */
const retrySavedConnections = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.RETRY_SAVED_CONNECTIONS_CHANNEL,
  payload: Schema.Void,
  result: Schema.Void,
  handler: Effect.fn("desktop.ipc.fork.retrySavedConnections")(function* () {
    const lifecycle = yield* DesktopLifecycle.DesktopLifecycle;
    yield* lifecycle.relaunch("retry saved connections");
  }),
});

/** The IPC methods that only the fork has. */
export const installForkIpc = Effect.fn("desktop.ipc.installForkIpc")(function* () {
  const ipc = yield* DesktopIpc.DesktopIpc;
  yield* ipc.handle(kitshnDeviceRequest);
  yield* ipc.handle(checkBeforeUpdateInstall);
  yield* ipc.handle(reportBrowserCapture);
  yield* ipc.handle(retrySavedConnections);
});
