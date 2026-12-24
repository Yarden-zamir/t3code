import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as TestClock from "effect/testing/TestClock";

import * as KitshnConnection from "./KitshnConnection.ts";
import { TEST_REGISTERED } from "./KitshnConnection.testkit.ts";
import { delegation } from "./KitshnMcpGrants.ts";

it.effect(
  "requires both a live machine link and an independent grant for this exact app and destination",
  () =>
    Effect.gen(function* () {
      const connection = yield* KitshnConnection.make;
      const destination = {
        connectionId: "app",
        memberId: "member",
        entryPlaceId: "entry",
        cardId: "local",
        placeId: TEST_REGISTERED.machineId,
        op: "t3.mcp.full_access",
      };
      const binding = {
        destination,
        machineId: "entry",
        assertion: "test",
        access: "auto" as const,
      };
      let paused = false;
      let granted = true;
      let machine = "entry";
      let stale = false;
      let legacy = false;
      yield* connection.setAppCardId("local");
      yield* connection.attach({
        registered: TEST_REGISTERED,
        answerOp: () => Effect.void,
        endStream: () => Effect.void,
        request: (input) =>
          Effect.gen(function* () {
            if (input.type === "check") {
              expect(input.level).toBe("use");
              return {
                allowed: true,
                reason: null,
                visitor: { verifier: "place", externalId: machine, passkey: false },
              };
            }
            expect(input).toEqual({ type: "client-grants", cardId: "local" });
            if (legacy) return {};
            if (stale) yield* connection.publish({ type: "grants-changed", cardIds: ["local"] });
            return {
              paused,
              grants: granted ? [{ ...destination, level: "control", endsAt: 5000 }] : [],
            };
          }),
      });
      const request = delegation(connection, destination, binding);
      const accepted = yield* request;
      expect(accepted).toMatchObject({ local: true, targets: [], access: "auto" });
      for (const other of [
        { connectionId: "other" },
        { memberId: "other" },
        { entryPlaceId: "other" },
        { op: "t3.mcp.auto" },
      ]) {
        expect(
          yield* delegation(connection, { ...destination, ...other }, binding),
        ).toBeUndefined();
      }
      expect(
        yield* delegation(connection, destination, { ...binding, machineId: "other" }),
      ).toBeUndefined();
      expect(
        yield* delegation(connection, destination, {
          ...binding,
          destination: { ...destination, cardId: "elsewhere" },
        }),
      ).toBeUndefined();
      machine = "other";
      expect(yield* request).toBeUndefined();
      machine = "entry";
      paused = true;
      expect(yield* request).toBeUndefined();
      paused = false;
      legacy = true;
      expect(yield* request).toBeUndefined();
      legacy = false;
      stale = true;
      expect(yield* request).toBeUndefined();
      stale = false;
      // The daemon restarts: the call waits, and only the new connection decides.
      const live = (yield* connection.current)!;
      const duringRestart = Effect.fn(function* (next: KitshnConnection.LiveConnection) {
        yield* connection.hold;
        const during = yield* Effect.forkChild(request, { startImmediately: true });
        yield* connection.attach(next);
        return yield* Fiber.join(during);
      });
      const withoutGrants = Effect.succeed({ paused: false, grants: [] });
      expect(
        yield* duringRestart({
          ...live,
          request: (input) =>
            input.type === "client-grants" ? withoutGrants : live.request(input),
        }),
      ).toBeUndefined();
      expect(yield* duringRestart(live)).toMatchObject({ local: true });
      const watching = yield* Effect.forkChild(accepted!.awaitLoss);
      yield* Effect.yieldNow;
      granted = false;
      yield* connection.publish({ type: "grants-changed", cardIds: ["local"] });
      yield* Fiber.join(watching);
      expect(yield* request).toBeUndefined();
      granted = true;
      yield* TestClock.adjust("5 seconds");
      expect(yield* request).toBeUndefined();
    }),
);

it.effect(
  "refuses an app after 10 s when a daemon that keeps closing never confirms the site",
  () =>
    Effect.gen(function* () {
      const connection = yield* KitshnConnection.make;
      const identity = {
        connectionId: "app",
        memberId: "member",
        entryPlaceId: TEST_REGISTERED.machineId,
        op: "t3.mcp.auto",
      };
      const live: KitshnConnection.LiveConnection = {
        registered: TEST_REGISTERED,
        answerOp: () => Effect.void,
        endStream: () => Effect.void,
        request: () =>
          Effect.succeed({
            paused: false,
            grants: [
              {
                ...identity,
                cardId: "local",
                placeId: identity.entryPlaceId,
                level: "use",
                endsAt: null,
              },
            ],
          }),
      };
      yield* connection.setAppCardId("local");
      yield* connection.attach(live);
      const ask = delegation(connection, identity, {
        cardId: "local",
        cardIds: ["local"],
        endsAt: Number.MAX_SAFE_INTEGER,
        valid: Effect.succeed(true),
      });
      expect(yield* ask).toMatchObject({ local: true });

      yield* connection.hold;
      const asked = yield* Effect.forkChild(ask, { startImmediately: true });
      for (const _close of [1, 2]) {
        yield* TestClock.adjust("4 seconds");
        yield* connection.attach(live);
        yield* connection.hold;
      }
      yield* connection.attach(live);
      expect(asked.pollUnsafe()).toBeUndefined();
      yield* TestClock.adjust("2 seconds");
      expect(asked.pollUnsafe()).toEqual(Exit.succeed(undefined));
    }),
);
