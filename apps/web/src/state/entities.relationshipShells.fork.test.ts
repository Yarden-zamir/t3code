import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import { describe, expect, it } from "vite-plus/test";

import { selectThreadRelationshipShells } from "./entities";

const shell = (id: string, parentThreadId: string | null = null) =>
  ({
    id,
    forkedFrom: null,
    lineage: { parentThreadId, relationshipToParent: parentThreadId === null ? null : "fork" },
  }) as unknown as OrchestrationV2ThreadShell;

const threadId = "current" as OrchestrationV2ThreadShell["id"];

describe("selectThreadRelationshipShells", () => {
  it("keeps the side chats nested inside its side chats, but not other grandchildren", () => {
    const sideChat = (id: string, parentThreadId: string) =>
      ({
        ...shell(id, parentThreadId),
        lineage: { parentThreadId, relationshipToParent: "fork", sideChat: true },
      }) as unknown as OrchestrationV2ThreadShell;
    const threads = [
      shell("current"),
      sideChat("side", "current"),
      sideChat("nested", "side"),
      sideChat("deeper", "nested"),
      shell("side-fork", "side"),
    ];
    expect(
      selectThreadRelationshipShells(threadId, null, threads).map((thread) => thread.id),
    ).toEqual(["current", "side", "nested", "deeper"]);
  });
});
