import {
  ConnectionTransientError,
  connectionRouteId,
  RequestHeaderStore,
} from "@t3tools/client-runtime/connection";
import {
  type ConnectionCatalogDocument,
  setRequestHeadersInCatalog,
} from "@t3tools/client-runtime/platform";
import * as Effect from "effect/Effect";

import { isDesktopLocalConnectionId } from "./desktopLocal";
import type { CatalogBackend, makeCatalogStore } from "./storage";

type CatalogStore = Effect.Success<ReturnType<typeof makeCatalogStore>>;

const staleWrites = new WeakSet<ConnectionTransientError>();

/**
 * Fork: every browser window of an origin writes the same document, each from its own copy. This
 * backend writes only over the document that this window read last. `retryStaleWrites` then starts
 * again from what the other window stored. No Web Lock, because a page over plain HTTP has none.
 * The desktop app has one window and its own file.
 */
export const writesOverLastRead = (
  backend: CatalogBackend,
  replace: (
    raw: string,
    replaces: (stored: unknown) => boolean,
  ) => Effect.Effect<boolean, ConnectionTransientError>,
): CatalogBackend => {
  if (backend.quarantine === undefined) return backend;
  let lastRead: string | null = null;
  return {
    ...backend,
    read: Effect.tap(backend.read, (raw) => Effect.sync(() => void (lastRead = raw))),
    write: Effect.fn("web.fork.catalog.writeOverLastRead")(function* (raw) {
      const wrote = yield* replace(
        raw,
        (stored) => (typeof stored === "string" ? stored : null) === lastRead,
      );
      if (wrote) {
        lastRead = raw;
        return;
      }
      const stale = new ConnectionTransientError({
        reason: "remote-unavailable",
        detail: "Another window changed the saved connections.",
      });
      staleWrites.add(stale);
      return yield* stale;
    }),
  };
};

/**
 * `after` without the profiles and credentials that this update added for a machine that is not in
 * the list. A late sign-in must not leave a credential of a removed machine behind. A backend on
 * this computer has a credential without a saved machine.
 */
function withoutOrphans(
  before: ConnectionCatalogDocument,
  after: ConnectionCatalogDocument,
): ConnectionCatalogDocument {
  const machines = new Set(after.targets.map((target) => target.environmentId));
  const connections = new Set(after.targets.map(connectionRouteId));
  const profiles = new Set(before.profiles.map((profile) => profile.connectionId));
  const credentials = new Set(before.credentials.map((credential) => credential.connectionId));
  return {
    ...after,
    // The profile of a new route comes before the route itself.
    profiles: after.profiles.filter(
      ({ connectionId, environmentId }) =>
        profiles.has(connectionId) || machines.has(environmentId),
    ),
    credentials: after.credentials.filter(
      ({ connectionId }) =>
        credentials.has(connectionId) ||
        connections.has(connectionId) ||
        isDesktopLocalConnectionId(connectionId),
    ),
  };
}

/**
 * Repeats a read and its write. It ends, because each repeat means that another window wrote. A
 * change that this window decided earlier leaves nothing of a machine that another one removed.
 */
export const retryStaleWrites = (store: CatalogStore): CatalogStore => ({
  ...store,
  update: (transform, sshTunnelClaim) =>
    Effect.retry(
      store.update((document) => withoutOrphans(document, transform(document)), sshTunnelClaim),
      { while: (error) => staleWrites.has(error) },
    ),
});

const requestHeadersOf = (document: ConnectionCatalogDocument, origin: string) =>
  document.requestHeaders.find((value) => value.origin === origin)?.headers ?? [];

export const requestHeaderStore = (catalog: CatalogStore) =>
  RequestHeaderStore.of({
    get: Effect.fn("RequestHeaderStore.get")(function (origin) {
      return Effect.map(catalog.read, (doc) => requestHeadersOf(doc, origin));
    }),
    set: Effect.fn("RequestHeaderStore.set")(function (origin, headers) {
      return catalog.update((doc) => setRequestHeadersInCatalog(doc, origin, headers));
    }),
  });
