/**
 * The kitshn 3 plugin socket protocol, against a fake daemon on a real Unix socket
 * (kitshn packages/daemon/src/v3/protocol.ts).
 */
import { describe, expect, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";

import * as KitshnConnection from "./KitshnConnection.ts";
import {
  type FakeDaemonLine as Line,
  fakeDaemon,
  TEST_PEER as PEER,
} from "./KitshnConnection.testkit.ts";

const REGISTER: KitshnConnection.RegisterInput = {
  version: "1.2.3",
  ops: [{ name: "t3.restart_server", mode: "call", level: "control" }],
};

describe("KitshnConnection.connectSession", () => {
  it.live("registers as t3 and reads the machine id from status", () =>
    Effect.gen(function* () {
      const daemon = yield* fakeDaemon();
      const session = yield* KitshnConnection.connectSession(
        daemon.path,
        REGISTER,
        () => Effect.void,
      );
      expect(session.registered).toEqual({
        protocol: "3.0.0",
        linkSocket: "/data/link.sock",
        peers: [PEER],
      });
      expect(session.machineId).toBe("place-self");
      expect(daemon.received[0]).toMatchObject({
        type: "register",
        plugin: "t3",
        version: "1.2.3",
        ops: REGISTER.ops,
      });
      expect(daemon.received[1]).toMatchObject({ type: "status" });
    }).pipe(Effect.scoped),
  );

  it.live("hands a push that comes before the register reply to onEvent, and answers it", () =>
    Effect.gen(function* () {
      const result = yield* Deferred.make<Line>();
      const daemon = yield* fakeDaemon((line, reply) => {
        if (line.type === "register") {
          reply({
            type: "op",
            id: "d1",
            op: "t3.restart_server",
            cardId: "place-self",
            caller: { leafId: "leaf-1", verifier: "person", externalId: "sam@example.com" },
            input: { cardId: "place-self" },
          });
          return false;
        }
        if (line.type === "result") Deferred.doneUnsafe(result, Effect.succeed(line));
        return false;
      });
      const events: Array<KitshnConnection.DaemonEvent> = [];
      yield* KitshnConnection.connectSession(daemon.path, REGISTER, (event, answers) => {
        events.push(event);
        return event.type === "op"
          ? answers.answerOp(event.id, { ok: true, data: { restarted: true } })
          : Effect.void;
      });
      expect(events[0]).toMatchObject({ type: "op", id: "d1", op: "t3.restart_server" });
      expect(yield* Deferred.await(result)).toEqual({
        type: "result",
        id: "d1",
        ok: true,
        data: { restarted: true },
      });
    }).pipe(Effect.scoped),
  );

  it.live("passes reach-changed on, and fails a call-op that made an Ask with its askId", () =>
    Effect.gen(function* () {
      const reached = yield* Deferred.make<KitshnConnection.DaemonEvent>();
      const daemon = yield* fakeDaemon((line, reply) => {
        if (line.type !== "call-op") return false;
        reply({ type: "reach-changed", peers: [] });
        reply({
          type: "reply",
          id: line.id,
          ok: false,
          error: "exec.run waits for an approver",
          askId: "ask-1",
        });
        return true;
      });
      const session = yield* KitshnConnection.connectSession(daemon.path, REGISTER, (event) =>
        event.type === "reach-changed" ? Deferred.succeed(reached, event) : Effect.void,
      );
      const error = yield* session
        .request({
          type: "call-op",
          op: "t3.stop_all_agents",
          input: { cardId: "place-b" },
          subject: "thread-1",
        })
        .pipe(Effect.asVoid, Effect.flip);
      expect(error).toMatchObject({ message: "exec.run waits for an approver", askId: "ask-1" });
      expect(daemon.received.at(-1)).toMatchObject({
        type: "call-op",
        op: "t3.stop_all_agents",
        input: { cardId: "place-b" },
        subject: "thread-1",
      });
      expect(yield* Deferred.await(reached)).toEqual({ type: "reach-changed", peers: [] });
    }).pipe(Effect.scoped),
  );

  it.live("completes closed when the daemon closes, and fails a request that waits", () =>
    Effect.gen(function* () {
      const daemon = yield* fakeDaemon((line) => line.type === "attest");
      const session = yield* KitshnConnection.connectSession(
        daemon.path,
        REGISTER,
        () => Effect.void,
      );
      const waiting = yield* Effect.forkChild(
        session.request({ type: "attest", subject: "thread-1" }).pipe(Effect.asVoid, Effect.flip),
      );
      yield* Effect.promise(() => daemon.socket).pipe(
        Effect.tap((socket) => Effect.sync(() => socket.end())),
      );
      expect(yield* session.closed).toBe("kitshn closed the plugin socket");
      expect(yield* Fiber.join(waiting)).toBeInstanceOf(KitshnConnection.KitshnRequestError);
    }).pipe(Effect.scoped),
  );
});
