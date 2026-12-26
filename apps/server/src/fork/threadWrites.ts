import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type * as Effect from "effect/Effect";

import * as McpToolAccess from "../mcp/McpToolAccess.ts";

// Fork (MM-1923): a metadata write neither runs nor stops code, so a terminal thread takes it
// without exec. In the queue, a cancel or a reorder sends nothing, unlike an edit or a promote.
export const writesThreadMetadata = <
  P extends { readonly threadId?: ThreadId | undefined },
  A,
  E,
  R,
>(
  handle: (params: P) => Effect.Effect<A, E, R>,
) => McpToolAccess.writesThreads((params: P) => [params.threadId], handle, { metadataOnly: true });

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
