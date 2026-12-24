import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, it } from "@effect/vitest";
import { EventId, MessageId, ThreadId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2DomainEvent } from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as EventSink from "./EventSink.ts";
import * as EventStore from "./EventStore.ts";
import * as ProjectionStore from "./ProjectionStore.ts";

const layerTest = EventSink.layer.pipe(
  Layer.provideMerge(
    Layer.mergeAll(
      EventStore.layer,
      ProjectionStore.layer.pipe(Layer.provide(NodeCrypto.layerDigest)),
    ).pipe(Layer.provideMerge(SqlitePersistence.layerMemory)),
  ),
);

const threadId = ThreadId.make("thread:preview-token");

const toolCall = (
  name: string,
  toolName: string,
  url: string,
  now: DateTime.Utc,
): OrchestrationV2DomainEvent => ({
  id: EventId.make(`event:${name}`),
  type: "turn-item.updated",
  threadId,
  occurredAt: now,
  payload: {
    id: TurnItemId.make(`item:${name}`),
    threadId,
    runId: null,
    nodeId: null,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal: 0,
    status: "completed",
    title: `Open ${url}`,
    startedAt: now,
    completedAt: now,
    updatedAt: now,
    type: "dynamic_tool",
    toolName,
    input: { url },
    output: [{ type: "text", text: JSON.stringify({ url }) }],
  },
});

it.effect("stores T3 credentials and preview URL tokens hidden, and other tools unchanged", () =>
  Effect.gen(function* () {
    const sink = yield* EventSink.EventSinkV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const now = yield* DateTime.now;
    // A fake token: the real one never enters a test.
    const pairingUrl = "http://127.0.0.1:5733/pair#token=fake-dev-token";
    const docsUrl = "https://docs.example.test/oauth?code=x";
    const printed = "http://peer/?c=t3code-pairing-credential-FAKE2345FAKE";

    const [preview, other, shell] = yield* sink.write({
      events: [
        toolCall("preview-open", "mcp__t3-code__preview_open", pairingUrl, now),
        toolCall("web-fetch", "WebFetch", docsUrl, now),
        toolCall("shell", "Bash", printed, now),
      ],
    });

    const persistedPreview = yield* projections.getTurnItem({
      threadId,
      itemId: TurnItemId.make("item:preview-open"),
    });
    for (const item of [preview?.event.payload, persistedPreview]) {
      assert.notInclude(JSON.stringify(item), "fake-dev-token");
      assert.include(JSON.stringify(item), "/pair#token=REDACTED");
    }
    const persistedOther = yield* projections.getTurnItem({
      threadId,
      itemId: TurnItemId.make("item:web-fetch"),
    });
    for (const item of [other?.event.payload, persistedOther]) {
      assert.include(JSON.stringify(item), "?code=x");
      assert.notInclude(JSON.stringify(item), "REDACTED");
    }
    const persistedShell = yield* projections.getTurnItem({
      threadId,
      itemId: TurnItemId.make("item:shell"),
    });
    for (const item of [shell?.event.payload, persistedShell]) {
      assert.notInclude(JSON.stringify(item), "FAKE2345FAKE");
      assert.include(JSON.stringify(item), "t3code-pairing-credential-REDACTED");
    }
  }).pipe(Effect.provide(layerTest)),
);

const message = (
  name: string,
  role: "user" | "assistant",
  text: string,
  now: DateTime.Utc,
): OrchestrationV2DomainEvent => ({
  id: EventId.make(`event:${name}`),
  type: "message.updated",
  threadId,
  occurredAt: now,
  payload: {
    id: MessageId.make(`message:${name}`),
    threadId,
    runId: null,
    nodeId: null,
    role,
    text,
    attachments: [],
    streaming: false,
    createdBy: role === "user" ? "user" : "agent",
    creationSource: role === "user" ? "web" : "provider",
    createdAt: now,
    updatedAt: now,
  },
});

it.effect("masks single-event writes and assistant messages, and keeps what the user wrote", () =>
  Effect.gen(function* () {
    const sink = yield* EventSink.EventSinkV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const sql = yield* SqlClient.SqlClient;
    const now = yield* DateTime.now;
    const printed = "code t3code-pairing-credential-FAKE2345FAKE";

    // One event at a time takes the single-event write path.
    const [shell] = yield* sink.write({ events: [toolCall("one", "Bash", printed, now)] });
    yield* sink.write({ events: [message("assistant", "assistant", printed, now)] });
    yield* sink.write({ events: [message("user", "user", printed, now)] });

    const persistedShell = yield* projections.getTurnItem({
      threadId,
      itemId: TurnItemId.make("item:one"),
    });
    for (const item of [shell?.event.payload, persistedShell]) {
      assert.notInclude(JSON.stringify(item), "FAKE2345FAKE");
    }
    const rows = yield* sql<{ role: string; payload_json: string }>`
      SELECT role, payload_json FROM orchestration_v2_projection_messages
      WHERE thread_id = ${threadId} ORDER BY role
    `;
    assert.deepEqual(
      rows.map((row) => [row.role, row.payload_json.includes("FAKE2345FAKE")]),
      [
        ["assistant", false],
        ["user", true],
      ],
    );
    // Search indexes the masked assistant text and the user's own text as written.
    const indexed = (term: string) =>
      sql<{ count: number }>`
        SELECT count(*) AS count FROM orchestration_v2_message_search
        WHERE orchestration_v2_message_search MATCH ${`"${term}"`}
      `.pipe(Effect.map((result) => result[0]?.count));
    assert.equal(yield* indexed("FAKE2345FAKE"), 1);
    assert.equal(yield* indexed("credential-REDACTED"), 1);
  }).pipe(Effect.provide(layerTest)),
);
