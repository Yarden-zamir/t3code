import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type * as Effect from "effect/Effect";

import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as McpToolAccess from "../mcp/McpToolAccess.ts";

/** Fork (MM-1923): a metadata write runs no code, so a terminal thread takes it without exec. */
export const writesThreadMetadata = <
  P extends { readonly threadId?: ThreadId | undefined },
  A,
  E,
  R,
>(
  handle: (params: P) => Effect.Effect<A, E, R>,
) => McpToolAccess.writesThreads((params: P) => [params.threadId], handle, { metadataOnly: true });

/** In the queue, a cancel or a reorder sends nothing, unlike an edit or a promote. */
export const writesThreadQueue = <
  P extends { readonly threadId?: ThreadId | undefined; readonly action: string },
  A,
  E,
  R,
>(
  handle: (params: P) => Effect.Effect<A, E, R>,
) =>
  McpToolAccess.writesThreads((params: P) => [params.threadId], handle, {
    metadataOnly: (input) => input.action === "cancel" || input.action === "reorder",
  });

/** An agent's own thread closes after its turn, and that later close would not look for work. */
export const ownThreadNotIdle = new OrchestratorMcpFailure({
  code: "invalid_request",
  message:
    "`onlyIfIdle` does not work on your own thread, because you work in it now. Leave it out: the thread closes when your turn ends.",
});
