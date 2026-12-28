import type { VcsError } from "@t3tools/contracts/vcs";
import * as Effect from "effect/Effect";

import { WORK_TREE_PROBE_OPERATION } from "../vcs/GitVcsDriver.ts";

// A failed probe must reach checkpoints and never populate the shared negative cache.
// Status and review can still show an unreadable work tree as absent.
export const handleProbeErrors =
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
