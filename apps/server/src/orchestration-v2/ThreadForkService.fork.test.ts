import { assert, it } from "@effect/vitest";
import {
  ContextTransferId,
  type OrchestrationV2Run,
  type OrchestrationV2ThreadProjection,
  RunId,
  ThreadId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import { makeRun, makeThread } from "../../testkit/PersistenceFixtures.ts";
import * as ThreadForkService from "./ThreadForkService.ts";

const now = DateTime.makeUnsafe("2026-07-24T09:00:00.000Z");
const sourceThreadId = ThreadId.make("thread:nested-side-chat-source");
const rootThreadId = ThreadId.make("thread:family-root");
const sourceRun = makeRun(sourceThreadId, RunId.make("run:nested-side-chat-source"), now);
const sideChatProjection: OrchestrationV2ThreadProjection = {
  thread: makeThread(sourceThreadId, now, {
    lineage: {
      rootThreadId,
      parentThreadId: ThreadId.make("thread:context-source"),
      relationshipToParent: "fork",
      sideChat: true,
    },
  }),
  runs: [sourceRun],
  attempts: [],
  nodes: [],
  subagents: [],
  providerSessions: [],
  providerThreads: [],
  providerTurns: [],
  runtimeRequests: [],
  messages: [],
  plans: [],
  turnItems: [],
  checkpointScopes: [],
  checkpoints: [],
  contextHandoffs: [],
  contextTransfers: [],
  visibleTurnItems: [],
  updatedAt: now,
};

const planNested = (
  run: OrchestrationV2Run | null,
  options: { readonly sourceContextBoundaryOrdinal?: number } = {},
) =>
  Effect.gen(function* () {
    const service = yield* ThreadForkService.ThreadForkServiceV2;
    return yield* service.plan({
      sourceProjection: sideChatProjection,
      sourceRun: run,
      sourceProviderThread: undefined,
      canonicalSourcePoint: { threadId: sourceThreadId, runId: sourceRun.id },
      transferId: ContextTransferId.make("context-transfer:nested-side-chat"),
      targetThreadId: ThreadId.make("thread:nested-side-chat-target"),
      title: "Nested side chat",
      sideChat: true,
      nestedSideChats: true,
      ...options,
      createdBy: "user",
      creationSource: "mobile",
      createdAt: now,
    });
  }).pipe(Effect.provide(ThreadForkService.layer));

it.effect("nests a side chat only from a completed turn after the last context clear", () =>
  Effect.gen(function* () {
    const nested = yield* planNested(sourceRun);
    assert.isTrue(nested.targetThread.lineage.sideChat);
    assert.equal(nested.targetThread.lineage.parentThreadId, sourceThreadId);
    assert.equal(nested.targetThread.lineage.rootThreadId, rootThreadId);
    const nestedDuringFirstTurn = yield* planNested(null).pipe(Effect.flip);
    assert.equal(
      nestedDuringFirstTurn.cause,
      "This side chat has no completed turn yet. Start a side chat from it after one of its turns completes.",
    );
    // An explicit run counts only when its turn completed.
    for (const status of ["failed", "interrupted", "cancelled"] as const) {
      const fromUnfinished = yield* planNested({ ...sourceRun, status }).pipe(Effect.flip);
      assert.equal(
        fromUnfinished.cause,
        "This side chat has no completed turn yet. Start a side chat from it after one of its turns completes.",
      );
    }
    const fromBeforeClear = yield* planNested(sourceRun, {
      sourceContextBoundaryOrdinal: sourceRun.ordinal + 1,
    }).pipe(Effect.flip);
    assert.equal(
      fromBeforeClear.cause,
      "This side chat has no completed turn since its context was cleared. Start a side chat from it after one completes.",
    );
  }),
);
