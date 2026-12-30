import type { OrchestrationV2ServerCommand } from "@t3tools/contracts/orchestrationV2";
import * as Effect from "effect/Effect";

import type * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import { pullRequestWakeMessagePrefix } from "../orchestration-v2/pullRequestWatch.ts";

/** Fork: the queued wakes of a thread for one pull request. */
export const readQueuedPullRequestWakes = Effect.fn("orchestrationV2.queuedPullRequestWakes")(
  function* (
    projectionStore: Pick<ProjectionStore.ProjectionStoreV2["Service"], "getThreadRecords">,
    command: Extract<
      OrchestrationV2ServerCommand,
      { readonly type: "thread.pull-request.unlink" | "thread.pull-request-watch.sync" }
    >,
    key: Parameters<typeof pullRequestWakeMessagePrefix>[0],
  ) {
    const prefix = pullRequestWakeMessagePrefix(key);
    const { runs } = yield* projectionStore.getThreadRecords(command.threadId, ["runs"]);
    return {
      prefix,
      runs: runs.filter((run) => run.status === "queued" && run.userMessageId.startsWith(prefix)),
    };
  },
);
