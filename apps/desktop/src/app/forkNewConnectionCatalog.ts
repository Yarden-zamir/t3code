import {
  ConnectionCatalogDocument,
  EMPTY_CONNECTION_CATALOG_DOCUMENT,
} from "@t3tools/client-runtime/platform";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import type {
  DesktopConnectionCatalogStoreDecodeError,
  DesktopConnectionCatalogStoreDocumentDecodeError,
  DesktopConnectionCatalogStoreMigrationError,
  DesktopConnectionCatalogStoreProtectionError,
  DesktopConnectionCatalogStoreReadError,
  DesktopConnectionCatalogStoreWriteError,
} from "./DesktopConnectionCatalogStore.ts";

const CatalogJson = Schema.fromJsonString(ConnectionCatalogDocument);
const decodeCatalog = Schema.decodeEffect(CatalogJson);
const encodeCatalog = Schema.encodeEffect(CatalogJson);

type Protection = DesktopConnectionCatalogStoreProtectionError;
type Write = DesktopConnectionCatalogStoreWriteError;

/** `ready`: there is a readable list. `denied`: the key store refused. `failed`: nothing changed. */
export type NewCatalogResult = "ready" | "denied" | "failed";

/**
 * Fork: after a yes from the person, an empty list in place of one that nobody can read. It replaces
 * only contents that were read and could not be decrypted or parsed, and copies them first. It asks
 * for the key before the copy, because a damaged file can fail before anything asked for it.
 */
export const startNewCatalog = Effect.fn("desktop.fork.startNewCatalog")(
  function* (
    read: Effect.Effect<
      Option.Option<string>,
      | DesktopConnectionCatalogStoreReadError
      | DesktopConnectionCatalogStoreDocumentDecodeError
      | DesktopConnectionCatalogStoreDecodeError
      | DesktopConnectionCatalogStoreMigrationError
      | Protection
      | Write
    >,
    encryptionAvailable: Effect.Effect<boolean, Protection>,
    keep: Effect.Effect<void, Write>,
    write: (catalog: string) => Effect.Effect<void, Protection | Write>,
  ) {
    const replace = Effect.gen(function* () {
      if (!(yield* encryptionAvailable)) return "failed" as const;
      yield* keep;
      yield* write(yield* encodeCatalog(EMPTY_CONNECTION_CATALOG_DOCUMENT));
      return "ready" as const;
    });
    return yield* read.pipe(
      Effect.flatMap(
        Option.match({ onNone: () => Effect.void, onSome: (list) => decodeCatalog(list) }),
      ),
      Effect.as("ready" as const),
      Effect.catchTags({
        DesktopConnectionCatalogStoreDocumentDecodeError: () => replace,
        DesktopConnectionCatalogStoreDecodeError: () => replace,
        SchemaError: () => replace,
      }),
    );
  },
  (result) =>
    result.pipe(
      Effect.catch((error) =>
        Effect.logWarning("Could not start a new connection catalog.", { error }).pipe(
          Effect.as(
            error._tag === "DesktopConnectionCatalogStoreProtectionError"
              ? ("denied" as const)
              : ("failed" as const),
          ),
        ),
      ),
    ),
);
