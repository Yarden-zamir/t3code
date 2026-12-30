import type { VcsError } from "@t3tools/contracts/vcs";
import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";

import { WORK_TREE_PROBE_OPERATION } from "../vcs/GitVcsDriver.ts";

// A failed probe must reach checkpoints and never populate the shared negative cache.
// Status and review can still show an unreadable work tree as absent.
const handleProbeErrors =
  (mode: "strict" | "display" | "resolve") =>
  <A>(probe: Effect.Effect<A, VcsError>) =>
    mode === "strict"
      ? probe
      : probe.pipe(
          Effect.catchTags({
            VcsProcessExitError: (error) =>
              error.operation === WORK_TREE_PROBE_OPERATION
                ? Effect.succeed(null)
                : Effect.fail(error),
            VcsRepositoryDetectionError: (error) =>
              mode === "display" ? Effect.succeed(null) : Effect.fail(error),
          }),
        );

/**
 * Runs `detect` on the physical folder behind `input.cwd`. The registry caches by folder, so a
 * symlink that points to another checkout asks for that checkout and never gets the old answer.
 * It costs no Git launch, and several names of one folder share one answer.
 */
export const probeRepository = <Input extends { readonly cwd: string }, A>(
  fileSystem: FileSystem.FileSystem,
  detect: (input: Input) => Effect.Effect<A, VcsError>,
  input: Input,
  mode: "strict" | "display" | "resolve",
) =>
  fileSystem.realPath(input.cwd).pipe(
    Effect.orElseSucceed(() => input.cwd),
    Effect.flatMap((cwd) => detect({ ...input, cwd })),
    handleProbeErrors(mode),
  );
