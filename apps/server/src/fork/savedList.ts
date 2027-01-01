import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import { fromJsonStringPretty, fromLenientJson } from "@t3tools/shared/schemaJson";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import * as ServerConfig from "../config.ts";

/** Fork: a list that the server keeps in `<stateDir>/<file>`, as `{ [field]: [...] }`. */
export const makeSavedList = Effect.fn("makeSavedList")(function* <A, I>(options: {
  /** Starts the log line about a broken file. */
  readonly name: string;
  readonly file: string;
  readonly field: string;
  readonly item: Schema.Codec<A, I>;
}) {
  const { stateDir } = yield* ServerConfig.ServerConfig;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const filePath = path.join(stateDir, options.file);
  const Saved = Schema.Record(Schema.String, Schema.Array(options.item));
  const encode = Schema.encodeEffect(fromJsonStringPretty(Saved));

  // A broken file must not stop the server. It starts with an empty list and logs why.
  const savedOnDisk = yield* fileSystem.readFileString(filePath).pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(fromLenientJson(Saved))),
    Effect.map((saved) => saved[options.field] ?? []),
    Effect.catch((cause) =>
      fileSystem.exists(filePath).pipe(
        Effect.orElseSucceed(() => false),
        Effect.flatMap((exists) =>
          exists
            ? Effect.logWarning(`${options.name} state file is unreadable; starting empty.`, {
                path: filePath,
                cause: String(cause),
              })
            : Effect.void,
        ),
        Effect.as([]),
      ),
    ),
  );
  const items = yield* Ref.make<ReadonlyArray<A>>(savedOnDisk);
  const writes = yield* Semaphore.make(1);
  return {
    get: Ref.get(items),
    update: (change: (current: ReadonlyArray<A>) => ReadonlyArray<A>) =>
      writes.withPermits(1)(
        Effect.gen(function* () {
          const next = change(yield* Ref.get(items));
          const contents = yield* encode({ [options.field]: next });
          yield* writeFileStringAtomically({ filePath, contents });
          yield* Ref.set(items, next);
        }).pipe(
          Effect.provideService(FileSystem.FileSystem, fileSystem),
          Effect.provideService(Path.Path, path),
        ),
      ),
  };
});
