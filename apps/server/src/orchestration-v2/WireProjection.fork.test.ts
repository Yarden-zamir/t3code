import { expect, it } from "@effect/vitest";
import { ThreadId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ContextHandoff } from "@t3tools/contracts/orchestrationV2";

import { projectContextHandoffForWire } from "./WireProjection.ts";

it("tells clients how much a summary left out, without the copied transcript", () => {
  const handoff = {
    status: "ready",
    summaryText: "PRIVATE_HANDOFF_TRANSCRIPT",
    history: {
      messages: [
        { role: "user", text: "PRIVATE_HANDOFF_TRANSCRIPT", threadId: ThreadId.make("t") },
      ],
      coverage: "recent",
      omittedItems: 7,
      omittedItemIds: [TurnItemId.make("omitted-1")],
    },
  } as unknown as OrchestrationV2ContextHandoff;
  expect(projectContextHandoffForWire(handoff)).toEqual({
    status: "ready",
    summaryText: "",
    history: { messages: [], coverage: "recent", omittedItems: 7 },
  });
});
