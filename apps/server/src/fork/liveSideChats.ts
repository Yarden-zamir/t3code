import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";

import type * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";

/** Fork: the side chats of a thread that still exist, and the ones they started, parents first. */
export const readLiveSideChatIds = Effect.fn("Orchestrator.liveSideChatIds")(function* (
  projectionStore: ProjectionStore.ProjectionStoreV2["Service"],
  threadId: ThreadId,
) {
  const visited = new Set<ThreadId>([threadId]);
  const queue: Array<ThreadId> = [threadId];
  for (let index = 0; index < queue.length; index += 1) {
    const parentId = queue[index]!;
    const { contextTransfers } = yield* projectionStore
      .getThreadRecords(parentId, ["contextTransfers"])
      .pipe(
        Effect.catchTags({
          ProjectionStoreThreadNotFoundError: () => Effect.succeed({ contextTransfers: [] }),
        }),
      );
    for (const transfer of contextTransfers) {
      if (transfer.type !== "fork" || transfer.sourceThreadId !== parentId) continue;
      if (visited.has(transfer.targetThreadId)) continue;
      const child = yield* projectionStore.findThread(transfer.targetThreadId);
      if (child?.lineage.sideChat === true && child.deletedAt === null) {
        visited.add(child.id);
        queue.push(child.id);
      }
    }
  }
  return queue.slice(1);
});
