import {
  ConnectionCatalogDocument,
  EMPTY_CONNECTION_CATALOG_DOCUMENT,
} from "@t3tools/client-runtime/platform";
import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import * as ElectronSafeStorage from "../electron/ElectronSafeStorage.ts";
import * as CatalogStore from "./DesktopConnectionCatalogStore.ts";

const CatalogJson = Schema.fromJsonString(ConnectionCatalogDocument);
const decodeCatalog = Schema.decodeEffect(CatalogJson);
const encodeCatalog = Schema.encodeEffect(CatalogJson);
const decodeJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));

type Service = CatalogStore.DesktopConnectionCatalogStore["Service"];
type Protection = CatalogStore.DesktopConnectionCatalogStoreProtectionError;
type Write = CatalogStore.DesktopConnectionCatalogStoreWriteError;

/** `ready`: there is a readable list. `denied`: the key store refused. `failed`: nothing changed. */
export type NewCatalogResult = "ready" | "denied" | "failed";

const MAX_READS = 3;

/**
 * Fork: a list that cannot be decrypted is an error and not an empty list, because the next save
 * would replace it. `startNew` is the way out after a yes from the person. Saves wait for it.
 */
export const withRecovery = Effect.fn("desktop.fork.withRecovery")(function* (
  store: Pick<Service, "get" | "set">,
  file: {
    readonly fileSystem: FileSystem.FileSystem;
    readonly catalogPath: string;
    readonly encryptionAvailable: Effect.Effect<boolean, Protection>;
    /** Copies the contents under a name that comes from the bytes. */
    readonly preserve: (
      contents: string,
      bytes: Uint8Array,
      error: ElectronSafeStorage.ElectronSafeStorageDecryptError,
    ) => Effect.Effect<void, Write>;
    /** Runs `beforeReplace` right before it replaces the file. An error there keeps the file. */
    readonly write: (
      catalog: string,
      beforeReplace: Effect.Effect<void, Write>,
    ) => Effect.Effect<void, Protection | Write>;
  },
) {
  const { catalogPath, encryptionAvailable } = file;
  const writes = yield* Semaphore.make(1);
  const readFile = file.fileSystem.readFileString(catalogPath).pipe(
    Effect.asSome,
    Effect.catchIf(
      (error) => error.reason._tag === "NotFound",
      () => Effect.succeedNone,
    ),
  );
  const get: Service["get"] = Effect.gen(function* () {
    const catalog = yield* store.get;
    if (Option.isSome(catalog)) return catalog;
    // A file that is not even JSON, such as the NULs that power loss leaves, holds no list to
    // recover. It reads as empty, and the next save keeps a copy of it.
    const holdsList = yield* readFile.pipe(
      Effect.map(
        (contents) => Option.isSome(contents) && Option.isSome(decodeJson(contents.value)),
      ),
      Effect.orElseSucceed(() => true),
    );
    if (!holdsList || !(yield* encryptionAvailable)) return catalog;
    return yield* new CatalogStore.DesktopConnectionCatalogStoreDecodeError({
      resource: "encryptedCatalog",
      catalogPath,
      cause: "The stored list cannot be decrypted.",
    });
  });
  const isReadable = get.pipe(
    Effect.flatMap(
      Option.match({ onNone: () => Effect.void, onSome: (list) => decodeCatalog(list) }),
    ),
    Effect.as(true),
    Effect.catchTags({
      DesktopConnectionCatalogStoreDecodeError: () => Effect.succeed(false),
      SchemaError: () => Effect.succeed(false),
    }),
  );
  const replaceError = (cause: unknown) =>
    new CatalogStore.DesktopConnectionCatalogStoreWriteError({
      operation: "replace-catalog-file",
      path: catalogPath,
      cause,
    });
  const changed = replaceError("The file changed during the recovery.");
  // Only contents that were read, could not be used and were copied may go. Another process can
  // write the file at any time, so the last look comes right before the replacement.
  const replaceUnreadable = Effect.gen(function* () {
    const contents = yield* readFile;
    if ((yield* isReadable) || Option.isNone(contents)) return null;
    const raw = contents.value;
    yield* file.preserve(
      raw,
      Buffer.from(raw),
      new ElectronSafeStorage.ElectronSafeStorageDecryptError({ cause: "unreadable" }),
    );
    const isSame = readFile.pipe(
      Effect.mapError(replaceError),
      Effect.flatMap((now) =>
        Option.isSome(now) && now.value === raw ? Effect.void : Effect.fail(changed),
      ),
    );
    const empty = yield* encodeCatalog(EMPTY_CONNECTION_CATALOG_DOCUMENT);
    yield* file.write(empty, isSame);
    return empty;
  }).pipe(Effect.retry({ times: MAX_READS - 1, while: (error) => error === changed }));
  // A save can pass an older one that still waits for the keychain. Each save is the whole list, so
  // the older one then has nothing to add. A save that failed replaces nothing. A
  // recovery that replaced the file counts as a save.
  let arrivals = 0;
  let saved: { readonly number: number; readonly catalog: string } | null = null;
  // The person can take minutes to answer the keychain, so the question comes before the lock.
  const startNew = Effect.gen(function* () {
    const number = (arrivals += 1);
    if (!(yield* encryptionAvailable)) return "failed" as const;
    yield* writes.withPermits(1)(
      Effect.map(replaceUnreadable, (catalog) => {
        if (catalog !== null) saved = { number, catalog };
      }),
    );
    return "ready" as const;
  }).pipe(
    Effect.catch((error) =>
      Effect.logWarning("Could not start a new connection catalog.", { error }).pipe(
        Effect.as(
          error._tag === "DesktopConnectionCatalogStoreProtectionError"
            ? ("denied" as const)
            : ("failed" as const),
        ),
      ),
    ),
  );
  const set: Service["set"] = Effect.fn("desktop.fork.connectionCatalog.set")(function* (catalog) {
    const number = (arrivals += 1);
    yield* encryptionAvailable;
    return yield* writes.withPermits(1)(
      Effect.gen(function* () {
        if (saved !== null && number < saved.number) return true;
        const isStored = yield* store.set(catalog);
        if (isStored) saved = { number, catalog };
        return isStored;
      }),
    );
  });
  const newestSaved: Service["newestSaved"] = Effect.fn(
    "desktop.fork.connectionCatalog.newestSaved",
  )((catalog) => Effect.sync(() => saved?.catalog ?? catalog));
  return CatalogStore.DesktopConnectionCatalogStore.of({
    get,
    set,
    newestSaved,
    startNew,
  });
});
