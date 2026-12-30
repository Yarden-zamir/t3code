import { CommandId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ThreadPullRequestKey } from "@t3tools/contracts/threadPullRequest";
import type * as Cause from "effect/Cause";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";

import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import { subagentWatchesOf } from "./subagentPullRequestWatch.ts";

/**
 * Fork: ends the watches of a lead's subagents on the pull requests that it just merged with
 * `pull_request_merge`, before the tool answers. The tool knows them exactly, also without a number
 * and in a stack, and the end is stored, so a restart cannot lose it. A merge that the host only
 * queued is news when it lands. A failure here must never look like a failed merge.
 */
export const makeEndSubagentWatches = Effect.gen(function* () {
  const engine = yield* Orchestrator.OrchestratorV2;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const random = yield* SecureRandom.SecureRandom;
  const logFailure = (threadId: ThreadId) =>
    Effect.catchCause((cause: Cause.Cause<unknown>) =>
      Effect.logWarning("Failed to end the watch of a merged pull request", { threadId, cause }),
    );
  return Effect.fnUntraced(
    function* (
      leadId: ThreadId,
      { host, repository }: Omit<ThreadPullRequestKey, "number">,
      layers: ReadonlyArray<{ readonly number: number }>,
      state: string | undefined,
    ) {
      if (state !== "merged") return;
      const merged = layers.map(({ number }) => ({ host, repository, number }));
      for (const { thread, links } of yield* subagentWatchesOf(projections, leadId, merged)) {
        for (const link of links) {
          // One that was stopped meanwhile refuses this, which must not keep the others.
          yield* engine
            .dispatch({
              type: "thread.pull-request-watch.sync",
              commandId: CommandId.make(`server:pr-watch-merged:${yield* random.uuidV4()}`),
              threadId: thread.id,
              host: link.host,
              repository: link.repository,
              number: link.number,
              startedAt: link.watch!.startedAt,
              watch: null,
            })
            .pipe(Effect.asVoid, logFailure(thread.id));
        }
      }
    },
    (effect, leadId) => effect.pipe(logFailure(leadId)),
  );
});
