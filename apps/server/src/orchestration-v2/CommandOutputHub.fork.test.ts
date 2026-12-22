import { assert, it } from "@effect/vitest";
import {
  type OrchestrationV2CommandOutputFrame,
  type OrchestrationV2TurnItem,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import {
  makePersistenceLayers,
  makeThread,
  TEST_PROVIDER_DRIVER,
  threadCreatedEvent,
  turnItemUpdatedEvent,
} from "../../testkit/PersistenceFixtures.ts";
import * as CommandOutputHub from "./CommandOutputHub.ts";
import * as EventSink from "./EventSink.ts";

const { layerAll } = makePersistenceLayers();

it.layer(CommandOutputHub.layer.pipe(Layer.provideMerge(layerAll)))("CommandOutputHub", (it) => {
  it.effect("a command interrupted without finish keeps the text held for masking", () =>
    Effect.gen(function* () {
      const hub = yield* CommandOutputHub.CommandOutputHub;
      const eventSink = yield* EventSink.EventSinkV2;
      const now = yield* DateTime.now;
      const threadId = ThreadId.make("thread:command-output-fork");
      const itemId = TurnItemId.make("turn-item:command");
      const writeCommandItem = (status: "running" | "interrupted") => {
        const item: OrchestrationV2TurnItem = {
          id: itemId,
          threadId,
          runId: null,
          nodeId: null,
          providerThreadId: null,
          providerTurnId: null,
          nativeItemRef: { driver: TEST_PROVIDER_DRIVER, nativeId: "tool-1", strength: "strong" },
          parentItemId: null,
          ordinal: 1,
          title: null,
          startedAt: now,
          completedAt: status === "running" ? null : now,
          updatedAt: now,
          type: "command_execution",
          input: "vp run build",
          status,
        };
        return eventSink.write({ events: [turnItemUpdatedEvent(`event:command:${status}`, item)] });
      };
      yield* eventSink.write({
        events: [threadCreatedEvent("event:command-output-thread", makeThread(threadId, now))],
      });
      yield* writeCommandItem("running");
      // A trailing "t" could start a credential prefix, so the hub holds it back.
      yield* hub.append({ threadId, itemId, chunk: "build output" });
      const frames = yield* Queue.unbounded<OrchestrationV2CommandOutputFrame>();
      yield* hub.subscribe({ threadId, itemId }).pipe(
        Stream.runForEach((frame) => Queue.offer(frames, frame)),
        Effect.forkScoped,
      );
      yield* Queue.take(frames);
      yield* TestClock.adjust("1 second");
      yield* writeCommandItem("interrupted");
      const final = yield* Queue.take(frames);
      assert.deepInclude(final, { kind: "replace", text: "build output", running: false });
    }),
  );
});
