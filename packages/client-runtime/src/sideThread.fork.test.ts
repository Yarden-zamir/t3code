import { ContextHandoffId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ContextTransfer } from "@t3tools/contracts/orchestrationV2";
import { describe, expect, it } from "vite-plus/test";
import { forkSummaryOmittedItems } from "./sideThread.ts";

describe("forkSummaryOmittedItems", () => {
  const threadId = ThreadId.make("side");
  const handoffId = ContextHandoffId.make("handoff");
  const projection = (
    resolution: OrchestrationV2ContextTransfer["resolution"],
  ): Parameters<typeof forkSummaryOmittedItems>[0] =>
    ({
      thread: { id: threadId },
      contextTransfers: [{ type: "fork", targetThreadId: threadId, resolution }],
      contextHandoffs: [
        { id: handoffId, history: { messages: [], coverage: "", omittedItems: 12 } },
      ],
    }) as never;

  it("counts what a portable summary left out, and nothing for a native copy", () => {
    expect(
      forkSummaryOmittedItems(
        projection({ strategy: "portable_context", contextHandoffId: handoffId }),
      ),
    ).toBe(12);
    expect(
      forkSummaryOmittedItems(
        projection({
          strategy: "native_fork",
          providerThreadRef: { kind: "provider_thread", nativeId: "n", strength: "strong" },
        } as never),
      ),
    ).toBeNull();
    expect(forkSummaryOmittedItems(projection(null))).toBeNull();
  });
});
