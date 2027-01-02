import type { VcsError } from "@t3tools/contracts/vcs";
import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";

/**
 * Runs `detect` on the physical folder behind `input.cwd`. The registry caches by folder, so a
 * symlink that points to another checkout asks for that checkout and never gets the old answer.
 * It costs no Git launch, and several names of one folder share one answer.
 */
export const onPhysicalFolder =
  <Input extends { readonly cwd: string }, A>(
    fileSystem: FileSystem.FileSystem,
    detect: (input: Input) => Effect.Effect<A, VcsError>,
  ) =>
  (input: Input) =>
    fileSystem.realPath(input.cwd).pipe(
      Effect.orElseSucceed(() => input.cwd),
      Effect.flatMap((cwd) => detect({ ...input, cwd })),
    );
