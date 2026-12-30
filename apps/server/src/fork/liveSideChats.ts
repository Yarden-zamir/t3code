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

/** Fork: the threads that a side chat lives inside, outermost first. */
export const readSideChatAncestorIds = Effect.fnUntraced(function* <E>(
  findThread: (
    threadId: ThreadId,
  ) => Effect.Effect<
    Effect.Success<ReturnType<ProjectionStore.ProjectionStoreV2["Service"]["findThread"]>>,
    E
  >,
  threadId: ThreadId,
) {
  const ancestors: Array<ThreadId> = [];
  const visited = new Set<ThreadId>([threadId]);
  let current = yield* findThread(threadId);
  while (current?.lineage.sideChat === true && current.lineage.parentThreadId !== null) {
    const parentId = current.lineage.parentThreadId;
    if (visited.has(parentId)) break;
    visited.add(parentId);
    ancestors.unshift(parentId);
    current = yield* findThread(parentId);
  }
  return ancestors;
});
