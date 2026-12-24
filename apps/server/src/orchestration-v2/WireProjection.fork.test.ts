import {
  ContextHandoffId,
  ProviderThreadId,
  EventId,
  RunId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { OrchestrationV2TurnItem } from "@t3tools/contracts/orchestrationV2";
import { describe, expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";
import { projectTurnItemForWire, projectDomainEventForWire } from "./WireProjection.ts";

const decodeTurnItem = Schema.decodeUnknownSync(OrchestrationV2TurnItem);

const base = {
  id: TurnItemId.make("tool-1"),
  type: "dynamic_tool" as const,
  threadId: ThreadId.make("thread-1"),
  runId: null,
  nodeId: null,
  providerThreadId: null,
  providerTurnId: null,
  nativeItemRef: null,
  parentItemId: null,
  ordinal: 1,
  status: "completed" as const,
  title: "MCP tool",
  toolName: "mcp__github__fetch_pr",
  input: { pr: 42 },
  startedAt: DateTime.makeUnsafe("2026-08-13T00:00:00.000Z"),
  completedAt: DateTime.makeUnsafe("2026-08-13T00:00:01.000Z"),
  updatedAt: DateTime.makeUnsafe("2026-08-13T00:00:01.000Z"),
};

describe("orchestration V2 wire projection", () => {
  it("keeps copied handoff transcripts out of activity items and live events", () => {
    const item = {
      ...base,
      type: "handoff" as const,
      contextHandoffId: ContextHandoffId.make("handoff:wire"),
      fromProviderThreadIds: [],
      toProviderThreadId: ProviderThreadId.make("target"),
      fromProviderInstanceIds: [],
      toProviderInstanceId: ProviderInstanceId.make("codex"),
      strategy: "full_thread_summary" as const,
      summary: "PRIVATE_HANDOFF_TRANSCRIPT",
    };
    const projected = projectTurnItemForWire(item);
    expect(projected).not.toHaveProperty("summary");
    expect(decodeTurnItem(projected)).toMatchObject({ contextHandoffId: item.contextHandoffId });
    const event = {
      id: EventId.make("handoff:wire"),
      type: "turn-item.updated" as const,
      threadId: base.threadId,
      occurredAt: base.updatedAt,
      payload: item,
    };
    expect(JSON.stringify(projectDomainEventForWire(event))).not.toContain(item.summary);
    expect(item.summary).toBe("PRIVATE_HANDOFF_TRANSCRIPT");

    const handoffEvent = projectDomainEventForWire({
      ...event,
      type: "context-handoff.updated",
      payload: {
        id: item.contextHandoffId,
        threadId: base.threadId,
        targetRunId: RunId.make("run-1"),
        fromProviderThreadIds: [],
        toProviderThreadId: item.toProviderThreadId,
        coveredRunOrdinals: { from: 1, to: 1 },
        strategy: "full_thread_summary",
        status: "ready",
        summaryMessageId: null,
        summaryText: item.summary,
        history: {
          messages: [
            {
              role: "user",
              text: item.summary,
              threadId: base.threadId,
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
        createdAt: base.updatedAt,
        updatedAt: base.updatedAt,
      },
    });
    expect(JSON.stringify(handoffEvent)).not.toContain(item.summary);
    // Side chat dividers show how much a summary left out.
    expect(handoffEvent).toMatchObject({ payload: { history: { messages: [], omittedItems: 7 } } });
  });
});
