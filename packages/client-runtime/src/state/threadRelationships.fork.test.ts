import { describe, expect, it } from "vite-plus/test";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  deriveThreadRelationshipGraph,
  immediateThreadRelationships,
  withNestedSideChatRows,
} from "./threadRelationships.ts";

describe("nested side chats", () => {
  it("lists a side chat's own side chats right after it, and leaves other forks out", () => {
    const root = ThreadId.make("root");
    const side = ThreadId.make("side");
    const nested = ThreadId.make("nested");
    const sideFork = ThreadId.make("side-fork");
    const sibling = ThreadId.make("sibling");
    const sideChatOf = (parentThreadId: ThreadId) => ({
      parentThreadId,
      relationshipToParent: "fork",
      sideChat: true,
    });
    const graph = deriveThreadRelationshipGraph({
      threads: [
        { id: root, lineage: { parentThreadId: null } },
        { id: side, lineage: sideChatOf(root) },
        { id: nested, lineage: sideChatOf(side) },
        { id: sideFork, lineage: { parentThreadId: side, relationshipToParent: "fork" } },
        { id: sibling, lineage: sideChatOf(root) },
      ] as never,
      projection: null,
    });
    const rows = withNestedSideChatRows(graph, immediateThreadRelationships(graph, root));
    expect(rows.map((row) => [row.threadId, row.fromThreadId, row.depth])).toEqual([
      [side, root, 1],
      [nested, side, 2],
      [sibling, root, 1],
    ]);
    // From the nested side chat, its parent is a parent row, not a side chat to expand.
    expect(
      withNestedSideChatRows(graph, immediateThreadRelationships(graph, nested)).map(
        (row) => row.threadId,
      ),
    ).toEqual([side]);
  });
});
