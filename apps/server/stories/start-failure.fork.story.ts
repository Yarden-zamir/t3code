import { assert, describe, it } from "@effect/vitest";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";

import { Story, Thread } from "../testkit/story/Story.ts";

describe("Fork spec: a run that does not start", () => {
  it.effect("says why, without secrets, when no known case covers the failure", () => {
    const thread = Thread.ref("unexpected-start-failure");
    const story = Story.make({
      name: "unexpected-start-failure",
      wrapProjectionStore: (store) => ({
        ...store,
        getTurnStartContext: (threadId, runId) =>
          store.getTurnStartContext(threadId, runId).pipe(
            Effect.map((context) =>
              Object.defineProperty({ ...context }, "contextTransfers", {
                get: () => {
                  throw new Error(`The disk is full, token=abc123 ${"x".repeat(50_000)}`);
                },
              }),
            ),
          ),
      }),
    });
    return story(
      Story.when(Thread.create(thread)),
      Story.when(Thread.send(thread, "Start my work")),
      ...[100, 200, 400, 800].flatMap((delay) => [
        Story.runs(thread, ["starting"]),
        Story.advance(Duration.millis(delay)),
      ]),
      Story.runs(thread, ["failed"]),
      Story.projection(thread, ({ turnItems }) => {
        const item = turnItems.findLast((candidate) => candidate.type === "error");
        assert.equal(item?.title, "Turn failed to start");
        const message = item?.type === "error" ? item.failure.message : "";
        assert.match(message, /^The disk is full, token=\[REDACTED\] x/);
        assert.isBelow(message.length, 10_000);
      }),
    );
  });
});
