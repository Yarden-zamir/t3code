// A real Unix socket stands in for the kitshn daemon.
// @effect-diagnostics nodeBuiltinImport:off
/**
 * The kitshn 3 plugin socket protocol, against a fake daemon on a real Unix socket
 * (kitshn packages/daemon/src/v3/protocol.ts).
 */
import * as NodeFS from "node:fs";
import * as NodeNet from "node:net";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { describe, expect, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";

import * as KitshnConnection from "./KitshnConnection.ts";

type Line = Record<string, unknown> & { readonly type: string; readonly id?: string };

const PEER = { cardId: "card-b", machineId: "place-b", address: "b.example.com" };
const REGISTER: KitshnConnection.RegisterInput = {
  version: "1.2.3",
  ops: [{ name: "t3.restart_server", mode: "call", level: "control" }],
};

/**
 * A fake daemon. `answer` gets each line of the plugin and the socket to answer on; the default
 * answers `register` and `status` like the daemon.
 */
const fakeDaemon = (
  answer: (line: Line, reply: (message: object) => void) => boolean = () => false,
) =>
  Effect.acquireRelease(
    Effect.callback<{
      readonly path: string;
      readonly received: Array<Line>;
      readonly socket: Promise<NodeNet.Socket>;
    }>((resume) => {
      const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "k3-"));
      const path = NodePath.join(dir, "plugins.sock");
      const received: Array<Line> = [];
      let connected: (socket: NodeNet.Socket) => void = () => undefined;
      const socket = new Promise<NodeNet.Socket>((resolve) => {
        connected = resolve;
      });
      const server = NodeNet.createServer((client) => {
        connected(client);
        const reply = (message: object) => client.write(`${JSON.stringify(message)}\n`);
        let buffer = "";
        client.on("data", (chunk) => {
          buffer += chunk.toString();
          let end = buffer.indexOf("\n");
          while (end >= 0) {
            const line = JSON.parse(buffer.slice(0, end)) as Line;
            buffer = buffer.slice(end + 1);
            end = buffer.indexOf("\n");
            received.push(line);
            if (answer(line, reply)) continue;
            if (line.type === "register") {
              reply({
                type: "reply",
                id: line.id,
                ok: true,
                data: { protocol: "3.0.0", linkSocket: "/data/link.sock", peers: [PEER] },
              });
            } else if (line.type === "status") {
              reply({
                type: "reply",
                id: line.id,
                ok: true,
                data: {
                  version: "3.0.0",
                  protocol: "3.0.0",
                  connected: true,
                  machineId: "place-self",
                  server: "https://kit.example.com",
                  plugins: [],
                  grantsCount: 1,
                },
              });
            }
          }
        });
      });
      server.listen(path, () => resume(Effect.succeed({ path, received, socket })));
      return Effect.sync(() => server.close());
    }),
    () => Effect.void,
  );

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
