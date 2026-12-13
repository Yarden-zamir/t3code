/** Fork: a kitshn 3 daemon connection for tests: a fixed `register` answer and scripted requests. */
// A real Unix socket stands in for the kitshn daemon.
// oxlint-disable effecttsgo/node-builtin-import -- the test kit runs a real local socket server.
import * as NodeFS from "node:fs";
import * as NodeNet from "node:net";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import * as KitshnConnection from "./KitshnConnection.ts";

export const TEST_MACHINE_ID = "place-self";
export const TEST_APP_CARD_ID = "card-t3-app";
const TEST_PEER: KitshnConnection.Peer = {
  cardId: "card-b",
  machineId: "place-b",
  address: "b.example.com",
  capabilities: ["external:t3"],
  level: "control",
};

/** The `register` answer of the fake daemon. */
export const TEST_REGISTERED: KitshnConnection.Registered = {
  protocol: KitshnConnection.KITSHN_PROTOCOL,
  linkSocket: "/data/link.sock",
  peers: [TEST_PEER],
  machineId: TEST_MACHINE_ID,
  machineName: "Studio",
  zone: "example.com",
};

/** One line that the plugin sent. */
export type FakeDaemonLine = Record<string, unknown> & {
  readonly type: string;
  readonly id?: string;
};

/**
 * A fake kitshn 3 daemon on a real Unix socket (kitshn packages/daemon/src/v3/protocol.ts).
 * `answer` gets each line of the plugin and a reply function, and returns true when it answered.
 * Otherwise the fake answers `register` like the daemon. `path` reuses the socket path of a
 * stopped fake, as a restarted daemon does. `stop` ends every connection and removes the socket.
 */
export const fakeDaemon = (
  answer: (line: FakeDaemonLine, reply: (message: object) => void) => boolean = () => false,
  options: { readonly path?: string } = {},
) =>
  Effect.acquireRelease(
    Effect.callback<{
      readonly path: string;
      readonly received: Array<FakeDaemonLine>;
      readonly socket: Promise<NodeNet.Socket>;
      readonly stop: Effect.Effect<void>;
    }>((resume) => {
      const path =
        options.path ??
        NodePath.join(NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "k3-")), "plugins.sock");
      const received: Array<FakeDaemonLine> = [];
      const clients = new Set<NodeNet.Socket>();
      let connected: (socket: NodeNet.Socket) => void = () => undefined;
      const socket = new Promise<NodeNet.Socket>((resolve) => {
        connected = resolve;
      });
      const server = NodeNet.createServer((client) => {
        clients.add(client);
        connected(client);
        // T3 ends its side when the test scope closes; Linux reports that as a reset.
        client.on("error", () => undefined);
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
                data: TEST_REGISTERED,
              });
            }
          }
        });
      });
      const stop = Effect.callback<void>((resumeStop) => {
        for (const client of clients) client.destroy();
        // A listening Unix socket server removes its path when it closes.
        if (server.listening) server.close(() => resumeStop(Effect.void));
        else resumeStop(Effect.void);
      });
      server.listen(path, () => resume(Effect.succeed({ path, received, socket, stop })));
      return Effect.sync(() => server.close());
    }),
    (daemon) => daemon.stop,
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
        registered: { ...TEST_REGISTERED, peers: [] },
        request,
        answerOp: () => Effect.void,
        endStream: () => Effect.void,
      });
      yield* connection.setAppCardId(TEST_APP_CARD_ID);
      return connection;
    }),
  );

const encodeMetadata = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

export const setThreadTitle = Effect.fn("test.setThreadTitle")(function* (
  title: string,
  metadata: object,
) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    INSERT INTO orchestration_v2_projection_threads
      (thread_id, project_id, title, default_provider, runtime_mode, interaction_mode, created_at, updated_at, payload_json)
    VALUES ('thread-1', 'project', ${title}, 'codex', 'full-access', 'default', 'now', 'now', ${encodeMetadata(metadata)})
    ON CONFLICT(thread_id) DO UPDATE SET title = excluded.title, payload_json = excluded.payload_json
  `;
});
