import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import type * as Schema from "effect/Schema";

/**
 * Fork: a JSON file of this server's kitshn state. Null means that there is none. A failed read
 * is an error and not "none", because the caller would then forget what the file says.
 */
export const readStateFile = Effect.fn("KitshnStateFile.read")(function* <A>(
  filePath: string,
  decode: (contents: string) => Effect.Effect<A, Schema.SchemaError>,
) {
  const fs = yield* FileSystem.FileSystem;
  if (!(yield* fs.exists(filePath))) return null;
  const contents = yield* fs.readFileString(filePath);
  return yield* decode(contents).pipe(Effect.orElseSucceed(() => "damaged" as const));
});
