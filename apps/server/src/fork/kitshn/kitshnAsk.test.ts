import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";

import { awaitAsk } from "./kitshnAsk.ts";
import { threadClaim } from "./KitshnCli.ts";
import * as KitshnConnection from "./KitshnConnection.ts";
import { layerKitshnConnection } from "./KitshnConnection.testkit.ts";

/** A daemon whose `ask-status` answers the next state of `states` on each read. */
const daemonWithAskStates = (states: ReadonlyArray<string>) => {
  const reads: Array<KitshnConnection.Request> = [];
  const layer = layerKitshnConnection((input) => {
    reads.push(input);
    if (input.type !== "ask-status") return Effect.die(`no answer for ${input.type}`);
    const state = states[Math.min(reads.length - 1, states.length - 1)] ?? "pending";
    return Effect.succeed({ id: input.askId, state, answer: null, expiresAt: 0 });
  });
  return { reads, layer };
};

const claim = threadClaim("thread-1");

describe("awaitAsk", () => {
  it.effect("reads the Ask as the subject that made it until an approver allows it", () => {
    const { reads, layer } = daemonWithAskStates(["pending", "approved"]);
    return Effect.gen(function* () {
      const waiting = yield* Effect.forkChild(
        awaitAsk({ askId: "ask-1", claim, deadlineMs: 60_000 }),
      );
      yield* TestClock.adjust("2 seconds");
      expect(yield* Fiber.join(waiting)).toEqual({ _tag: "approved" });
      expect(reads).toEqual([
        { type: "ask-status", askId: "ask-1", subject: "thread-thread-1" },
        { type: "ask-status", askId: "ask-1", subject: "thread-thread-1" },
      ]);
    }).pipe(Effect.provide(Layer.fresh(layer)));
  });

  it.effect("stops at a denial, and at the deadline while the Ask still waits", () => {
    const denied = daemonWithAskStates(["denied"]);
    const pending = daemonWithAskStates(["pending"]);
    return Effect.gen(function* () {
      expect(
        yield* awaitAsk({ askId: "ask-2", claim, deadlineMs: 60_000 }).pipe(
          Effect.provide(denied.layer),
        ),
      ).toEqual({ _tag: "closed", message: "kitshn closed the Ask ask-2: denied." });
      expect(
        yield* awaitAsk({ askId: "ask-3", claim, deadlineMs: 1_000 }).pipe(
          Effect.provide(pending.layer),
        ),
      ).toEqual({ _tag: "pending" });
    });
  });
});
