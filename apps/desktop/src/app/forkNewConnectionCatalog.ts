import {
  ConnectionCatalogDocument,
  EMPTY_CONNECTION_CATALOG_DOCUMENT,
} from "@t3tools/client-runtime/platform";
import * as Effect from "effect/Effect";
import * as Base64 from "effect/encoding/Base64";
import type * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import * as ElectronSafeStorage from "../electron/ElectronSafeStorage.ts";
import * as CatalogStore from "./DesktopConnectionCatalogStore.ts";

const CatalogJson = Schema.fromJsonString(ConnectionCatalogDocument);
const decodeCatalog = Schema.decodeEffect(CatalogJson);
const encodeCatalog = Schema.encodeEffect(CatalogJson);
const decodeFile = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ encryptedCatalog: Schema.String })),
);

type Service = CatalogStore.DesktopConnectionCatalogStore["Service"];
type Protection = CatalogStore.DesktopConnectionCatalogStoreProtectionError;
type Write = CatalogStore.DesktopConnectionCatalogStoreWriteError;

/** `ready`: there is a readable list. `denied`: the key store refused. `failed`: nothing changed. */
export type NewCatalogResult = "ready" | "denied" | "failed";

/** The bytes that name the copy of a file. A list that cannot be decrypted has its copy already. */
function contentOf(raw: string): Uint8Array {
  const bytes = Option.map(decodeFile(raw), (file) => Base64.decode(file.encryptedCatalog));
  return Option.isSome(bytes) && Result.isSuccess(bytes.value)
    ? bytes.value.success
    : Buffer.from(raw);
}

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
    /** Asks `mayReplace` right before it replaces the file. False when it may not. */
    readonly write: (
      catalog: string,
      mayReplace: Effect.Effect<boolean>,
    ) => Effect.Effect<false | void, Protection | Write>;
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
    const isStored = yield* file.fileSystem
      .exists(catalogPath)
      .pipe(Effect.orElseSucceed(() => true));
    if (!isStored || !(yield* encryptionAvailable)) return catalog;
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
      DesktopConnectionCatalogStoreDocumentDecodeError: () => Effect.succeed(false),
      DesktopConnectionCatalogStoreDecodeError: () => Effect.succeed(false),
      SchemaError: () => Effect.succeed(false),
    }),
  );
  // Only contents that were read, could not be used and were copied may go. It asks for the key
  // before the copy, because a damaged file can fail before anything asked for it.
  const replaceUnreadable = Effect.gen(function* () {
    const empty = yield* encodeCatalog(EMPTY_CONNECTION_CATALOG_DOCUMENT);
    while (true) {
      const contents = yield* readFile;
      if ((yield* isReadable) || Option.isNone(contents)) return "ready" as const;
      if (!(yield* encryptionAvailable)) return "failed" as const;
      const raw = contents.value;
      yield* file.preserve(
        raw,
        contentOf(raw),
        new ElectronSafeStorage.ElectronSafeStorageDecryptError({ cause: "unreadable" }),
      );
      const isSame = readFile.pipe(
        Effect.map((now) => Option.isSome(now) && now.value === raw),
        Effect.orElseSucceed(() => false),
      );
      // Another process wrote meanwhile, so look at its list.
      if ((yield* file.write(empty, isSame)) !== false) return "ready" as const;
    }
  });
  const startNew = replaceUnreadable.pipe(
    writes.withPermits(1),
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
  const set: Service["set"] = Effect.fn("desktop.fork.connectionCatalog.set")(function (catalog) {
    return writes.withPermits(1)(store.set(catalog));
  });
  return CatalogStore.DesktopConnectionCatalogStore.of({
    get,
    set,
    startNew,
  });
});
