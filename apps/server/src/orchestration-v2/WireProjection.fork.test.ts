import {
  ContextHandoffId,
  EventId,
  ProviderThreadId,
  RunId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts";
import { describe, expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";

import { projectDomainEventForWire } from "./WireProjection.ts";

describe("orchestration V2 wire projection", () => {
  it("keeps the left-out count of a live handoff and drops its transcript", () => {
    const now = DateTime.makeUnsafe("2026-08-13T00:00:01.000Z");
    const threadId = ThreadId.make("thread-1");
    const summary = "PRIVATE_HANDOFF_TRANSCRIPT";
    const handoffEvent = projectDomainEventForWire({
      id: EventId.make("handoff:wire"),
      type: "context-handoff.updated",
      threadId,
      occurredAt: now,
      payload: {
        id: ContextHandoffId.make("handoff:wire"),
        threadId,
        targetRunId: RunId.make("run-1"),
        fromProviderThreadIds: [],
        toProviderThreadId: ProviderThreadId.make("target"),
        coveredRunOrdinals: { from: 1, to: 1 },
        strategy: "full_thread_summary",
        status: "ready",
        summaryMessageId: null,
        summaryText: summary,
        history: {
          messages: [
            {
              role: "user",
              text: summary,
              threadId,
              runId: null,
              itemId: TurnItemId.make("message-1"),
              providerThreadId: null,
              status: "completed",
              kind: "message",
            },
          ],
          coverage: "recent",
          omittedItems: 7,
          omittedItemIds: [TurnItemId.make("omitted-1")],
        },
        createdByProviderInstanceId: null,
        createdAt: now,
        updatedAt: now,
      },
    });
    expect(JSON.stringify(handoffEvent)).not.toContain(summary);
    // Side chat dividers show how much a summary left out.
    expect(handoffEvent).toMatchObject({ payload: { history: { messages: [], omittedItems: 7 } } });
  });
});
