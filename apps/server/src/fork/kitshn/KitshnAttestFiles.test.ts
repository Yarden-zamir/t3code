import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import * as ServerConfig from "../../config.ts";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import * as KitshnAttestFiles from "./KitshnAttestFiles.ts";
import * as KitshnConnection from "./KitshnConnection.ts";
import { layerKitshnConnection, setThreadTitle } from "./KitshnConnection.testkit.ts";

const signed = (n: number) => Effect.succeed({ token: `token-${n}`, exp: 0, externalId: "x" });
const refused = Effect.fail(new KitshnConnection.KitshnRequestError({ message: "not ready" }));

/** A daemon that answers the n-th `attest` with `daemon.answer(n)`, and records each request. */
const harness = () => {
  const attests: Array<KitshnConnection.Request> = [];
  const daemon = {
    answer: (n: number): Effect.Effect<unknown, KitshnConnection.KitshnRequestError> => signed(n),
  };
  const connection = layerKitshnConnection((input) => {
    if (input.type !== "attest") return Effect.die(`no answer for ${input.type}`);
    attests.push(input);
    return daemon.answer(attests.length);
  });
  const layer = KitshnAttestFiles.layer.pipe(
    Layer.provideMerge(connection),
    Layer.provideMerge(SqlitePersistence.layerMemory),
    Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "kitshn-attest-" })),
    Layer.provideMerge(NodeServices.layer),
  );
  return { attests, daemon, layer };
};

const session = { threadId: "thread-1", providerSessionId: "session-1" };

describe("KitshnAttestFiles", () => {
  it.effect(
    "keeps the subject without exposing a prompt, placeholder, deleted title or lookup error",
    () => {
      const { attests, layer } = harness();
      return Effect.gen(function* () {
        const files = yield* KitshnAttestFiles.KitshnAttestFiles;
        const sql = yield* SqlClient.SqlClient;
        const checkUnnamed = Effect.fn("test.checkUnnamed")(function* () {
          expect(yield* files.issue(session)).toBeDefined();
          expect(attests.at(-1)).toEqual({
            type: "attest",
            subject: "thread-thread-1",
            group: "agents",
            ttlMs: 3_600_000,
          });
        });
        yield* checkUnnamed();
        for (const [title, metadata] of [
          ["Private first line", {}],
          ["Ambiguous legacy seed", { titleRenamed: false, lineage: { parentThreadId: null } }],
          ["Private seed", { titleRegeneration: { requestId: "initial" } }],
          [
            "Private task",
            {
              titleRenamed: false,
              lineage: { parentThreadId: "parent" },
              forkedFrom: { nodeId: "task" },
            },
          ],
          ["thread-1", { titleRenamed: true }],
          ["New thread", { titleRenamed: true }],
          ["\u0001\u007f\u009f", { titleRenamed: true }],
        ] as const) {
          yield* setThreadTitle(title, metadata);
          yield* checkUnnamed();
        }
        yield* setThreadTitle("Deleted", { titleRenamed: true });
        yield* sql`UPDATE orchestration_v2_projection_threads SET deleted_at = 'now'`;
        yield* checkUnnamed();
        yield* sql`UPDATE orchestration_v2_projection_threads SET deleted_at = NULL, payload_json = '{'`;
        yield* checkUnnamed();
      }).pipe(Effect.provide(layer));
    },
  );

  it.effect("uses the explicit task name only for the matching child", () => {
    const { attests, layer } = harness();
    return Effect.gen(function* () {
      const files = yield* KitshnAttestFiles.KitshnAttestFiles;
      const sql = yield* SqlClient.SqlClient;
      const metadata = {
        titleRenamed: false,
        lineage: { parentThreadId: "parent" },
        forkedFrom: { nodeId: "task" },
      };
      yield* sql`
        INSERT INTO orchestration_v2_projection_subagents
          (subagent_id, thread_id, parent_node_id, provider, child_thread_id, origin, status, updated_at, payload_json)
        VALUES ('task', 'parent', 'node', 'codex', 'thread-1', 'app_owned', 'running', 'now',
          '{"title":"Inspect cargo","prompt":"Private task instructions"}')
      `;
      yield* setThreadTitle("Inspect cargo", metadata);
      yield* files.issue(session);
      expect(attests[0]).toMatchObject({ labels: { displayName: "Inspect cargo" } });
      yield* sql`UPDATE orchestration_v2_projection_subagents SET child_thread_id = 'other'`;
      yield* files.issue(session);
      expect(attests[1]).toBeDefined();
      expect(attests[1]).not.toHaveProperty("labels");
    }).pipe(Effect.provide(layer));
  });

  it.effect("writes an owner-only file of the agent's token, renews it, and removes it", () => {
    const { attests, layer } = harness();
    return Effect.gen(function* () {
      const files = yield* KitshnAttestFiles.KitshnAttestFiles;
      const fs = yield* FileSystem.FileSystem;
      yield* setThreadTitle("  First\nname\u0085here  ", { titleRenamed: true });
      const file = yield* files.issue(session);
      if (file === undefined) return expect.unreachable("no file");
      expect(yield* fs.readFileString(file)).toBe("token-1");
      expect((yield* fs.stat(file)).mode & 0o777).toBe(0o600);
      expect(attests[0]).toMatchObject({
        type: "attest",
        subject: "thread-thread-1",
        group: "agents",
        labels: { displayName: "First name here" },
      });

      yield* setThreadTitle("x".repeat(255) + "🚀", {
        titleRenamed: true,
        titleChangedAt: "2026-01-01T00:00:01.000Z",
      });
      yield* TestClock.adjust("30 minutes");
      // The renewal that the clock woke takes the file lock first; `forget` waits for it.
      yield* Effect.yieldNow;
      yield* files.forget(() => false);
      expect(yield* fs.readFileString(file)).toBe("token-2");
      expect(attests[1]).toEqual({
        ...attests[0],
        labels: { displayName: "x".repeat(255), displayNameAt: "1767225601000" },
      });

      yield* files.forget((entry) => entry.threadId === "thread-1");
      expect(yield* fs.exists(file)).toBe(false);
      yield* TestClock.adjust("30 minutes");
      expect(attests).toHaveLength(2);
    }).pipe(Effect.provide(layer));
  });

  it.effect("hands out the file before the daemon signs, then retries soon and renews", () => {
    const { attests, daemon, layer } = harness();
    return Effect.gen(function* () {
      const files = yield* KitshnAttestFiles.KitshnAttestFiles;
      const fs = yield* FileSystem.FileSystem;
      const asked = yield* Queue.unbounded<number>();
      daemon.answer = (n) =>
        Queue.offer(asked, n).pipe(
          Effect.andThen(n === 1 ? Effect.never : n === 2 ? refused : signed(n)),
        );
      // An attempt holds the file lock from its request to its write, so `forget` waits for it.
      const attempted = Effect.fn("test.attempted")(function* (n: number) {
        expect(yield* Queue.take(asked)).toBe(n);
        yield* files.forget(() => false);
      });

      const issuing = yield* Effect.forkChild(files.issue(session));
      expect(yield* Queue.take(asked)).toBe(1);
      yield* TestClock.adjust("2 seconds");
      const file = yield* Fiber.join(issuing);
      if (file === undefined) return expect.unreachable("no file");
      expect(yield* fs.exists(file)).toBe(false);

      yield* TestClock.adjust("5 seconds");
      yield* attempted(2);
      expect(yield* fs.exists(file)).toBe(false);
      yield* TestClock.adjust("15 seconds");
      yield* attempted(3);
      expect(yield* fs.readFileString(file)).toBe("token-3");

      yield* TestClock.adjust("29 minutes");
      expect(attests).toHaveLength(3);
      yield* TestClock.adjust("1 minute");
      yield* attempted(4);
      expect(yield* fs.readFileString(file)).toBe("token-4");
    }).pipe(Effect.provide(layer));
  });

  it.effect("asks nothing without a daemon, and writes the file once one connects", () => {
    const { attests, daemon, layer } = harness();
    return Effect.gen(function* () {
      const files = yield* KitshnAttestFiles.KitshnAttestFiles;
      const connection = yield* KitshnConnection.KitshnConnection;
      const fs = yield* FileSystem.FileSystem;
      const asked = yield* Queue.unbounded<number>();
      daemon.answer = (n) => Queue.offer(asked, n).pipe(Effect.andThen(signed(n)));
      const live = yield* connection.current;
      yield* connection.attach(null);

      const file = yield* files.issue(session);
      if (file === undefined) return expect.unreachable("no file");
      yield* TestClock.adjust("2 hours");
      expect(attests).toHaveLength(0);
      expect(yield* fs.exists(file)).toBe(false);

      yield* connection.attach(live);
      expect(yield* Queue.take(asked)).toBe(1);
      yield* files.forget(() => false);
      expect(yield* fs.readFileString(file)).toBe("token-1");
    }).pipe(Effect.provide(layer));
  });

  it.effect("stops the retries of a session that `forget` removes before its first token", () => {
    const { attests, daemon, layer } = harness();
    return Effect.gen(function* () {
      const files = yield* KitshnAttestFiles.KitshnAttestFiles;
      const fs = yield* FileSystem.FileSystem;
      daemon.answer = () => refused;
      const file = yield* files.issue(session);
      if (file === undefined) return expect.unreachable("no file");
      yield* files.forget((entry) => entry.threadId === "thread-1");
      daemon.answer = signed;
      yield* TestClock.adjust("2 hours");
      expect(attests).toHaveLength(1);
      expect(yield* fs.exists(file)).toBe(false);
    }).pipe(Effect.provide(layer));
  });
});
