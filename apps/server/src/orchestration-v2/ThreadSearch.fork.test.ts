import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, it } from "@effect/vitest";
import { EventId, MessageId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2DomainEvent } from "@t3tools/contracts/orchestrationV2";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { idleThreadProjection, liveThreadShell } from "../mcp/McpToolAccess.testkit.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProjectStore from "./ProjectStore.ts";
import * as ThreadSearch from "./ThreadSearch.ts";

const layerTest = Layer.mergeAll(
  ThreadSearch.layer,
  ProjectionStore.layer.pipe(Layer.provide(NodeCrypto.layerDigest)),
  ProjectStore.layer,
).pipe(Layer.provideMerge(SqlitePersistence.layerMemory));

it.effect("finds the messages of a side chat only after it became a full thread", () =>
  Effect.gen(function* () {
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const parent = ThreadId.make("parent");
    const { thread } = idleThreadProjection(liveThreadShell(parent));
    const at = thread.createdAt;
    yield* (yield* ProjectStore.ProjectStoreV2).apply({
      type: "project.created",
      sequence: 0,
      eventId: EventId.make("project"),
      aggregateKind: "project",
      aggregateId: thread.projectId,
      occurredAt: "1970-01-01T00:00:00.000Z",
      commandId: null,
      causationEventId: null,
      correlationId: null,
      metadata: {},
      payload: {
        projectId: thread.projectId,
        title: "Project",
        workspaceRoot: "/work",
        defaultModelSelection: null,
        scripts: [],
        createdAt: "1970-01-01T00:00:00.000Z",
        updatedAt: "1970-01-01T00:00:00.000Z",
      },
    });
    for (const [name, sideChat] of [
      ["side-chat", true],
      ["promoted", false],
    ] as const) {
      const threadId = ThreadId.make(name);
      const lineage = { parentThreadId: parent, relationshipToParent: "fork", sideChat };
      const event = { threadId, occurredAt: at };
      yield* projections.apply({
        ...event,
        id: EventId.make(`created:${name}`),
        type: "thread.created",
        payload: { ...thread, id: threadId, lineage: { ...lineage, rootThreadId: parent } },
      } as OrchestrationV2DomainEvent);
      yield* projections.apply({
        ...event,
        id: EventId.make(`message:${name}`),
        type: "message.updated",
        payload: {
          createdBy: "user",
          creationSource: "web",
          id: MessageId.make(name),
          threadId,
          runId: null,
          nodeId: null,
          role: "user",
          text: "Keep the pelican notes",
          attachments: [],
          streaming: false,
          createdAt: at,
          updatedAt: at,
        },
      });
    }
    const { matches } = yield* (yield* ThreadSearch.ThreadSearch).search({ query: "pelican" });
    assert.deepEqual(
      matches.map((match) => match.threadId),
      [ThreadId.make("promoted")],
    );
  }).pipe(Effect.provide(layerTest)),
);
