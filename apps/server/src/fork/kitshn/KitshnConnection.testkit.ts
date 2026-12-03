/** Fork: a kitshn 3 daemon connection for tests: a fixed `register` answer and scripted requests. */
// A real Unix socket stands in for the kitshn daemon.
// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFS from "node:fs";
import * as NodeNet from "node:net";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as KitshnConnection from "./KitshnConnection.ts";

export const TEST_MACHINE_ID = "place-self";
export const TEST_APP_CARD_ID = "card-t3-app";
export const TEST_PEER = { cardId: "card-b", machineId: "place-b", address: "b.example.com" };

/** One line that the plugin sent. */
export type FakeDaemonLine = Record<string, unknown> & {
  readonly type: string;
  readonly id?: string;
};

/**
 * A fake kitshn 3 daemon on a real Unix socket (kitshn packages/daemon/src/v3/protocol.ts).
 * `answer` gets each line of the plugin and a reply function, and returns true when it answered.
 * Otherwise the fake answers `register` and `status` like the daemon.
 */
export const fakeDaemon = (
  answer: (line: FakeDaemonLine, reply: (message: object) => void) => boolean = () => false,
) =>
  Effect.acquireRelease(
    Effect.callback<{
      readonly path: string;
      readonly received: Array<FakeDaemonLine>;
      readonly socket: Promise<NodeNet.Socket>;
    }>((resume) => {
      const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "k3-"));
      const path = NodePath.join(dir, "plugins.sock");
      const received: Array<FakeDaemonLine> = [];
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
            const line = JSON.parse(buffer.slice(0, end)) as FakeDaemonLine;
            buffer = buffer.slice(end + 1);
            end = buffer.indexOf("\n");
            received.push(line);
            if (answer(line, reply)) continue;
            if (line.type === "register") {
              reply({
                type: "reply",
                id: line.id,
                ok: true,
                data: { protocol: "3.0.0", linkSocket: "/data/link.sock", peers: [TEST_PEER] },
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
                  machineId: TEST_MACHINE_ID,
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

/** The daemon's `check` at one level: one answer for each set of identity headers and level. */
export const answerCheck =
  (
    answerFor: (
      headers: Readonly<Record<string, string>>,
      level: KitshnConnection.Level,
    ) => KitshnConnection.ReplyOf<"check">,
  ) =>
  (input: KitshnConnection.Request): Effect.Effect<unknown, KitshnConnection.KitshnRequestError> =>
    input.type === "check"
      ? Effect.succeed(answerFor(input.headers, input.level))
      : Effect.die(`The test daemon does not answer ${input.type}.`);

/** The real connection service with a live fake daemon attached and an app card. */
export const layerKitshnConnection = (
  request: (
    input: KitshnConnection.Request,
  ) => Effect.Effect<unknown, KitshnConnection.KitshnRequestError>,
) =>
  Layer.effect(
    KitshnConnection.KitshnConnection,
    Effect.gen(function* () {
      const connection = yield* KitshnConnection.make;
      yield* connection.attach({
        registered: {
          protocol: KitshnConnection.KITSHN_PROTOCOL,
          linkSocket: "/link.sock",
          peers: [],
        },
        machineId: TEST_MACHINE_ID,
        request,
        answerOp: () => Effect.void,
        endStream: () => Effect.void,
      });
      yield* connection.setAppCardId(TEST_APP_CARD_ID);
      return connection;
    }),
  );
