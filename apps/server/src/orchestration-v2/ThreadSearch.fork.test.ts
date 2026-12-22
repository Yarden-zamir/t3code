import { assert, it } from "@effect/vitest";
import { EventId, MessageId, ThreadId } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import {
  makeMessage,
  makePersistenceLayers,
  makeThread,
  messageUpdatedEvent,
  threadCreatedEvent,
} from "../../testkit/PersistenceFixtures.ts";
import * as ProjectStore from "./ProjectStore.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ThreadSearch from "./ThreadSearch.ts";

const layerTest = Layer.merge(ThreadSearch.layer, ProjectStore.layer).pipe(
  Layer.provideMerge(makePersistenceLayers().layerStores),
);

it.layer(layerTest)("ThreadSearch", (it) => {
  it.effect("finds a promoted side chat and skips one still attached to its parent", () =>
    Effect.gen(function* () {
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const search = yield* ThreadSearch.ThreadSearch;
      const now = DateTime.makeUnsafe("2026-09-27T00:00:00.000Z");
      const parent = ThreadId.make("thread:tokens-parent");
      const sideChat = ThreadId.make("thread:tokens-side-chat");
      const promoted = ThreadId.make("thread:tokens-promoted-side-chat");
      const projectId = makeThread(parent, now).projectId;
      const chat = (threadId: ThreadId, sideChat: boolean) =>
        threadCreatedEvent(
          `created:${threadId}`,
          makeThread(threadId, now, {
            projectId,
            lineage: {
              parentThreadId: parent,
              relationshipToParent: "fork",
              rootThreadId: parent,
              sideChat,
            },
          }),
        );
      const message = (threadId: ThreadId, text: string) =>
        messageUpdatedEvent(
          `message:${threadId}`,
          makeMessage(threadId, MessageId.make(`message:${threadId}`), now, { role: "user", text }),
        );
      const createdAt = DateTime.formatIso(now);
      yield* (yield* ProjectStore.ProjectStoreV2).apply({
        sequence: 0,
        eventId: EventId.make("created:project"),
        aggregateKind: "project",
        aggregateId: projectId,
        occurredAt: createdAt,
        commandId: null,
        causationEventId: null,
        correlationId: null,
        metadata: {},
        type: "project.created",
        payload: {
          projectId,
          title: "Search",
          workspaceRoot: "/work/search",
          defaultModelSelection: null,
          scripts: [],
          createdAt,
          updatedAt: createdAt,
        },
      });
      yield* Effect.forEach(
        [
          threadCreatedEvent("created:parent", makeThread(parent, now)),
          chat(sideChat, true),
          message(sideChat, "Why rename ThreadSearchService?"),
          chat(promoted, false),
          message(promoted, "Keep the ThreadSearchService notes"),
        ],
        projections.apply,
        { discard: true },
      );

      const result = yield* search.search({ query: "search servi" });
      assert.deepEqual(
        result.matches.map((match) => [match.threadId, match.snippet]),
        [[promoted, "Keep the ThreadSearchService notes"]],
      );
    }),
  );
});
