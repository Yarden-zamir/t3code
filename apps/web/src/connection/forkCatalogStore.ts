import { ConnectionTransientError, RequestHeaderStore } from "@t3tools/client-runtime/connection";
import {
  type ConnectionCatalogDocument,
  setRequestHeadersInCatalog,
  withoutOrphans,
} from "@t3tools/client-runtime/platform";
import * as Effect from "effect/Effect";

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
