import * as Effect from "effect/Effect";

import type { ConnectionTransientError } from "../connection/model.ts";
import { RequestHeaderStore } from "../connection/requestHeaders.ts";
import {
  type ConnectionCatalogDocument,
  setRequestHeadersInCatalog,
} from "../platform/storageDocument.ts";

/** Fork: the store of the request headers, kept in the connection catalog of a mobile app. */
export function makeRequestHeaderStore(catalog: {
  readonly read: Effect.Effect<ConnectionCatalogDocument, ConnectionTransientError>;
  readonly update: (
    transform: (document: ConnectionCatalogDocument) => ConnectionCatalogDocument,
  ) => Effect.Effect<void, ConnectionTransientError>;
}) {
  return RequestHeaderStore.of({
    get: Effect.fn("RequestHeaderStore.get")(function (origin) {
      return catalog.read.pipe(
        Effect.map(
          (document) =>
            document.requestHeaders.find((value) => value.origin === origin)?.headers ?? [],
        ),
      );
    }),
    set: Effect.fn("RequestHeaderStore.set")(function (origin, headers) {
      return catalog.update((document) => setRequestHeadersInCatalog(document, origin, headers));
    }),
  });
}
