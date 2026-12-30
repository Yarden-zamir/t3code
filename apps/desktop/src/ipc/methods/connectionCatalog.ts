import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Electron from "electron";

import * as DesktopConnectionCatalogStore from "../../app/DesktopConnectionCatalogStore.ts";
import * as DesktopEnvironment from "../../app/DesktopEnvironment.ts";
import { getDesktopOrigin } from "../../electron/ElectronProtocol.ts";
import * as ElectronRequestHeaders from "../../electron/ElectronRequestHeaders.ts";
import * as IpcChannels from "../channels.ts";
import * as DesktopIpc from "../DesktopIpc.ts";
import * as SshOnboardingClaims from "../SshOnboardingClaims.ts";

// The catalog holds the per-origin request headers, so every read or write
// refreshes the headers the main process adds to requests.
const applyRequestHeaders = Effect.fn("desktop.ipc.connectionCatalog.applyRequestHeaders")(
  function* (catalog: string | null) {
    const environment = yield* DesktopEnvironment.DesktopEnvironment;
    const skipped = ElectronRequestHeaders.applyConnectionCatalog(
      catalog,
      getDesktopOrigin(environment.isDevelopment),
    );
    if (skipped.length > 0) {
      yield* Effect.logWarning("Skipped invalid request headers in the connection catalog.", {
        origins: skipped,
      });
    }
  },
);

const storeCatalog = Effect.fn("desktop.ipc.connectionCatalog.store")(function* (catalog: string) {
  const store = yield* DesktopConnectionCatalogStore.DesktopConnectionCatalogStore;
  const stored = yield* store.set(catalog);
  // Headers that were not stored must not apply either.
  if (stored) yield* applyRequestHeaders(yield* store.newestSaved(catalog));
  return stored;
});

export const getConnectionCatalog = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.GET_CONNECTION_CATALOG_CHANNEL,
  payload: Schema.Void,
  result: Schema.NullOr(Schema.String),
  handler: Effect.fn("desktop.ipc.connectionCatalog.get")(function* () {
    const store = yield* DesktopConnectionCatalogStore.DesktopConnectionCatalogStore;
    const catalog = Option.getOrNull(yield* store.get);
    yield* applyRequestHeaders(catalog);
    return catalog;
  }),
});

export const setConnectionCatalog = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.SET_CONNECTION_CATALOG_CHANNEL,
  payload: Schema.Union([
    Schema.String,
    Schema.Struct({ catalog: Schema.String, sshTunnelClaim: Schema.String }),
  ]),
  result: Schema.Boolean,
  handler: Effect.fn("desktop.ipc.connectionCatalog.set")(function* (input, event) {
    if (typeof input === "string") return yield* storeCatalog(input);
    const renderer = event === undefined ? undefined : Electron.webContents.fromId(event.sender.id);
    return renderer === undefined
      ? false
      : yield* SshOnboardingClaims.save(
          renderer,
          input.sshTunnelClaim,
          storeCatalog(input.catalog),
        );
  }),
});

export const isCloudflareAccessChallenged = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.IS_CLOUDFLARE_ACCESS_CHALLENGED_CHANNEL,
  payload: Schema.String,
  result: Schema.Boolean,
  handler: Effect.fn("desktop.ipc.connectionCatalog.isCloudflareAccessChallenged")(function* (url) {
    return yield* Effect.sync(() => ElectronRequestHeaders.isCloudflareAccessChallenged(url));
  }),
});
