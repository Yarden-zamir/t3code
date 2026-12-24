import type { OrchestrationV2DomainEvent } from "@t3tools/contracts/orchestrationV2";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";

import * as McpSessionRegistry from "../../mcp/McpSessionRegistry.ts";
import * as ProjectionStore from "../../orchestration-v2/ProjectionStore.ts";

/**
 * Fork: ends the credential and the kitshn identity of each archived or deleted thread. Upstream
 * ends them with the provider sessions that the thread still lists, and a thread that left a
 * shared provider lists none.
 */
export const endIdentityOfClosedThreads = Effect.fn("Kitshn.endIdentityOfClosedThreads")(function* <
  E,
>(events: Stream.Stream<OrchestrationV2DomainEvent, E>) {
  const registry = yield* McpSessionRegistry.McpSessionRegistry;
  const threads = yield* ProjectionStore.ProjectionStoreV2;
  yield* events.pipe(
    Stream.filter((event) => event.type === "thread.archived" || event.type === "thread.deleted"),
    Stream.runForEach((event) =>
      Effect.gen(function* () {
        // Restored meanwhile, so a new session can own the credential by now.
        const restored =
          event.type === "thread.archived" &&
          (yield* threads.findThread(event.threadId).pipe(
            Effect.map((thread) => thread?.archivedAt === null),
            Effect.orElseSucceed(() => false),
          ));
        if (!restored) yield* registry.revokeThread(event.threadId);
      }),
    ),
    Effect.catch((cause) =>
      Effect.logWarning("kitshn: no longer ends the identity of closed threads.", { cause }),
    ),
  );
});
