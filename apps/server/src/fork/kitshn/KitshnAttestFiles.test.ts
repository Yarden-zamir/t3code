import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";
import * as Queue from "effect/Queue";
import * as References from "effect/References";
import * as Scheduler from "effect/Scheduler";
import * as HttpServer from "effect/http/HttpServer";
import * as NetAddress from "effect/net/NetAddress";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import * as ServerConfig from "../../config.ts";
import * as ServerEnvironment from "../../environment/ServerEnvironment.ts";
import * as McpSessionRegistry from "../../mcp/McpSessionRegistry.ts";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import * as KitshnAttestFiles from "./KitshnAttestFiles.ts";
import * as KitshnConnection from "./KitshnConnection.ts";
import { layerKitshnConnection, setThreadTitle } from "./KitshnConnection.testkit.ts";

const signed = (n: number) => Effect.succeed({ token: `token-${n}`, exp: 0, externalId: "x" });
const refused = Effect.fail(new KitshnConnection.KitshnRequestError({ message: "not ready" }));

/**
 * A daemon that answers the n-th `attest` with `hooks.answer(n)`, and records each request.
 * `hooks.renaming` runs before the rename of a file write, `hooks.wrote` after it, `hooks.removing`
 * before a removal, `hooks.logged` after a log line and `hooks.makingFolder` before a folder
 * creation, of which the next `hooks.folderFailures` fail.
 */
const harness = () => {
  const attests: Array<KitshnConnection.Request> = [];
  const hooks = {
    answer: (n: number): Effect.Effect<unknown, KitshnConnection.KitshnRequestError> => signed(n),
    renaming: Effect.void as Effect.Effect<void>,
    wrote: (_file: string): Effect.Effect<void> => Effect.void,
    logged: (_message: string): void => undefined,
    removing: (_path: string): Effect.Effect<void> => Effect.void,
    folderFailures: 0,
    makingFolder: Effect.void as Effect.Effect<void>,
  };
  const connection = layerKitshnConnection((input) => {
    if (input.type !== "attest") return Effect.die(`no answer for ${input.type}`);
    attests.push(input);
    return hooks.answer(attests.length);
  });
  // `writeFileStringAtomically` ends with the rename onto the file.
  const watchedFileSystem = Layer.effect(
    FileSystem.FileSystem,
    Effect.map(FileSystem.FileSystem, (fs) =>
      FileSystem.FileSystem.of({
        ...fs,
        rename: (from, to) =>
          Effect.suspend(() => hooks.renaming).pipe(
            Effect.andThen(fs.rename(from, to)),
            Effect.tap(() => hooks.wrote(to)),
          ),
        remove: (path, options) =>
          hooks.removing(path).pipe(Effect.andThen(fs.remove(path, options))),
        makeDirectory: (path, options) =>
          Effect.suspend(() => hooks.makingFolder).pipe(
            Effect.andThen(() =>
              hooks.folderFailures-- > 0
                ? Effect.fail(
                    PlatformError.systemError({
                      _tag: "PermissionDenied",
                      module: "FileSystem",
                      method: "makeDirectory",
                      description: "Forced folder failure.",
                    }),
                  )
                : fs.makeDirectory(path, options),
            ),
          ),
      }),
    ),
  );
  const layer = KitshnAttestFiles.layer.pipe(
    Layer.provide(watchedFileSystem),
    Layer.provideMerge(connection),
    Layer.provideMerge(SqlitePersistence.layerMemory),
    Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "kitshn-attest-" })),
    Layer.provideMerge(NodeServices.layer),
    Layer.provideMerge(
      Logger.layer(
        [
          Logger.make(({ message }) =>
            hooks.logged(String(Array.isArray(message) ? message[0] : message)),
          ),
        ],
        { mergeWithExisting: false },
      ),
    ),
    Layer.provideMerge(Layer.succeed(References.MinimumLogLevel, "Debug")),
  );
  return { attests, hooks, layer };
};

/** The daemon's requests, the service's writes and its log lines, in order. */
const observe = Effect.fn("test.observe")(function* (hooks: ReturnType<typeof harness>["hooks"]) {
  const asked = yield* Queue.unbounded<number>();
  const written = yield* Queue.unbounded<string>();
  const logged = yield* Queue.unbounded<string>();
  const answer = hooks.answer;
  hooks.answer = (n) => Queue.offer(asked, n).pipe(Effect.andThen(answer(n)));
  hooks.wrote = (file) => Queue.offer(written, file).pipe(Effect.asVoid);
  hooks.logged = (message) => {
    if (message.startsWith("kitshn:")) Queue.offerUnsafe(logged, message);
  };
  return { asked, written, logged };
});

const session = { threadId: "thread-1", providerSessionId: "session-1" };
const other = { threadId: "thread-2", providerSessionId: "session-2" };
const newer = { threadId: "thread-1", providerSessionId: "session-3" };

/** The real registry over the files of the test. */
const makeRegistry = McpSessionRegistry.__testing.make().pipe(
  Effect.provideService(
    HttpServer.HttpServer,
    HttpServer.HttpServer.of({
      address: NetAddress.inetAddressFromIpStringUnsafe("127.0.0.1", 43123),
      serve: (() => Effect.void) as HttpServer.HttpServer["Service"]["serve"],
    }),
  ),
  Effect.provideService(
    ServerEnvironment.ServerEnvironment,
    ServerEnvironment.ServerEnvironment.of({
      getEnvironmentId: Effect.succeed(EnvironmentId.make("environment-1")),
      getDescriptor: Effect.die("unused"),
    }),
  ),
  Effect.provide(NodeCrypto.layer),
);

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

  it.effect("names a thread whose id is too long for kitshn by its hash", () => {
    const { attests, hooks, layer } = harness();
    return Effect.gen(function* () {
      const files = yield* KitshnAttestFiles.KitshnAttestFiles;
      const { written } = yield* observe(hooks);
      const fits = "a".repeat(121);
      for (const threadId of [fits, `${fits}b`, `${fits}c`]) {
        yield* files.issue({ threadId, providerSessionId: threadId });
        yield* Queue.take(written);
      }
      const subjects = attests.map((attest) => ("subject" in attest ? attest.subject : undefined));
      expect(subjects[0]).toBe(`thread-${fits}`);
      expect(subjects[1]).toMatch(/^thread-sha256:[0-9a-f]{64}$/);
      expect(subjects[2]).toMatch(/^thread-sha256:[0-9a-f]{64}$/);
      expect(subjects[2]).not.toBe(subjects[1]);
      // An id that spells the name of another thread does not get it.
      const spelled = String(subjects[1]).slice("thread-".length);
      yield* files.issue({ threadId: spelled, providerSessionId: spelled });
      yield* Queue.take(written);
      expect(attests.at(-1)).not.toMatchObject({ subject: subjects[1] });
    }).pipe(Effect.provide(layer));
  });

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
    const { attests, hooks, layer } = harness();
    return Effect.gen(function* () {
      const files = yield* KitshnAttestFiles.KitshnAttestFiles;
      const fs = yield* FileSystem.FileSystem;
      const { written } = yield* observe(hooks);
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
      yield* Queue.take(written);
      yield* TestClock.adjust("30 minutes");
      yield* Queue.take(written);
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
    const { attests, hooks, layer } = harness();
    return Effect.gen(function* () {
      const files = yield* KitshnAttestFiles.KitshnAttestFiles;
      const fs = yield* FileSystem.FileSystem;
      hooks.answer = (n) => (n === 1 ? Effect.never : n === 2 ? refused : signed(n));
      const { asked, written, logged } = yield* observe(hooks);
      // An attempt logs its outcome right before its loop starts the next wait.
      const failed = Queue.take(logged).pipe(Effect.map((line) => line.includes("retrying")));

      const issuing = yield* Effect.forkChild(files.issue(session));
      expect(yield* Queue.take(asked)).toBe(1);
      yield* TestClock.adjust("2 seconds");
      const file = yield* Fiber.join(issuing);
      if (file === undefined) return expect.unreachable("no file");
      expect(yield* failed).toBe(true);
      expect(yield* fs.exists(file)).toBe(false);

      yield* TestClock.adjust("5 seconds");
      expect(yield* Queue.take(asked)).toBe(2);
      expect(yield* failed).toBe(true);
      yield* TestClock.adjust("15 seconds");
      expect(yield* Queue.take(asked)).toBe(3);
      expect(yield* Queue.take(written)).toBe(file);
      expect(yield* failed).toBe(false);
      expect(yield* fs.readFileString(file)).toBe("token-3");

      yield* TestClock.adjust("29 minutes");
      expect(attests).toHaveLength(3);
      yield* TestClock.adjust("1 minute");
      expect(yield* Queue.take(written)).toBe(file);
      expect(yield* fs.readFileString(file)).toBe("token-4");
    }).pipe(Effect.provide(layer));
  });

  it.effect("asks nothing without a daemon, and writes the file once one connects", () => {
    const { attests, hooks, layer } = harness();
    return Effect.gen(function* () {
      const files = yield* KitshnAttestFiles.KitshnAttestFiles;
      const connection = yield* KitshnConnection.KitshnConnection;
      const fs = yield* FileSystem.FileSystem;
      const { written } = yield* observe(hooks);
      const live = yield* connection.current;
      yield* connection.attach(null);

      const file = yield* files.issue(session);
      if (file === undefined) return expect.unreachable("no file");
      yield* TestClock.adjust("2 hours");
      expect(attests).toHaveLength(0);
      expect(yield* fs.exists(file)).toBe(false);

      yield* connection.attach(live);
      expect(yield* Queue.take(written)).toBe(file);
      expect(yield* fs.readFileString(file)).toBe("token-1");
    }).pipe(Effect.provide(layer));
  });

  it.effect("stops the retries of a session that `forget` removes before its first token", () => {
    const { attests, hooks, layer } = harness();
    return Effect.gen(function* () {
      const files = yield* KitshnAttestFiles.KitshnAttestFiles;
      const fs = yield* FileSystem.FileSystem;
      hooks.answer = () => refused;
      const file = yield* files.issue(session);
      if (file === undefined) return expect.unreachable("no file");
      yield* files.forget((entry) => entry.threadId === "thread-1");
      hooks.answer = signed;
      yield* TestClock.adjust("2 hours");
      expect(attests).toHaveLength(1);
      expect(yield* fs.exists(file)).toBe(false);
    }).pipe(Effect.provide(layer));
  });

  it.effect("never writes the file of a session that `forget` removes while it waits", () => {
    const { attests, hooks, layer } = harness();
    return Effect.gen(function* () {
      const files = yield* KitshnAttestFiles.KitshnAttestFiles;
      const fs = yield* FileSystem.FileSystem;
      const signing = yield* Deferred.make<void>();
      hooks.answer = (n) => Deferred.await(signing).pipe(Effect.andThen(signed(n)));
      const { asked } = yield* observe(hooks);

      const issuing = yield* Effect.forkChild(files.issue(session));
      expect(yield* Queue.take(asked)).toBe(1);
      yield* files.forget((entry) => entry.threadId === "thread-1");
      yield* Deferred.succeed(signing, undefined);
      const file = yield* Fiber.join(issuing);
      if (file === undefined) return expect.unreachable("no file");
      yield* TestClock.adjust("2 hours");
      expect(attests).toHaveLength(1);
      expect(yield* fs.exists(file)).toBe(false);
    }).pipe(Effect.provide(layer));
  });

  it.effect("serves other sessions while the daemon is slow to sign one", () => {
    const { hooks, layer } = harness();
    return Effect.gen(function* () {
      const files = yield* KitshnAttestFiles.KitshnAttestFiles;
      const fs = yield* FileSystem.FileSystem;
      hooks.answer = (n) => (n === 1 ? Effect.never : signed(n));
      const { asked } = yield* observe(hooks);

      const slow = yield* Effect.forkChild(files.issue(session));
      expect(yield* Queue.take(asked)).toBe(1);
      const file = yield* files.issue(other);
      if (file === undefined) return expect.unreachable("no file");
      expect(yield* fs.readFileString(file)).toBe("token-2");
      yield* files.forget((entry) => entry.threadId === "thread-2");
      expect(yield* fs.exists(file)).toBe(false);

      yield* TestClock.adjust("2 seconds");
      expect(yield* Fiber.join(slow)).toBeDefined();
    }).pipe(Effect.provide(layer));
  });

  it.effect("creates the folder on a later issue after a failure at startup", () => {
    const { hooks, layer } = harness();
    hooks.folderFailures = 2;
    return Effect.gen(function* () {
      const files = yield* KitshnAttestFiles.KitshnAttestFiles;
      const fs = yield* FileSystem.FileSystem;
      expect(yield* files.issue(session)).toBeUndefined();
      const file = yield* files.issue(session);
      if (file === undefined) return expect.unreachable("no file");
      expect(yield* fs.readFileString(file)).toBe("token-1");
      const path = yield* Path.Path;
      expect((yield* fs.stat(path.dirname(file))).mode & 0o777).toBe(0o700);
    }).pipe(Effect.provide(layer));
  });

  it.effect("stops the renewal of a session whose `forget` is interrupted", () => {
    const { attests, hooks, layer } = harness();
    return Effect.gen(function* () {
      const files = yield* KitshnAttestFiles.KitshnAttestFiles;
      const fs = yield* FileSystem.FileSystem;
      const file = yield* files.issue(session);
      if (file === undefined) return expect.unreachable("no file");
      const removing = yield* Deferred.make<void>();
      const removed = yield* Deferred.make<void>();
      hooks.removing = () =>
        Deferred.succeed(removing, undefined).pipe(Effect.andThen(Deferred.await(removed)));

      const forgetting = yield* Effect.forkChild(
        files.forget((entry) => entry.threadId === "thread-1"),
      );
      yield* Deferred.await(removing);
      // The interruption arrives while the file removal is still held open.
      const interrupting = yield* Effect.forkChild(Fiber.interrupt(forgetting), {
        startImmediately: true,
      });
      yield* Deferred.succeed(removed, undefined);
      yield* Fiber.join(interrupting);
      expect(Exit.hasInterrupts(yield* Fiber.await(forgetting))).toBe(true);
      hooks.removing = () => Effect.void;
      yield* files.forget((entry) => entry.threadId === "thread-1");

      yield* TestClock.adjust("61 minutes");
      expect(attests).toHaveLength(1);
      expect(yield* fs.exists(file)).toBe(false);
    }).pipe(Effect.provide(layer));
  });

  it.effect("drops a session that `forget` removes while its folder is being created", () => {
    const { attests, hooks, layer } = harness();
    hooks.folderFailures = 1;
    return Effect.gen(function* () {
      const files = yield* KitshnAttestFiles.KitshnAttestFiles;
      const making = yield* Deferred.make<void>();
      const made = yield* Deferred.make<void>();
      hooks.makingFolder = Deferred.succeed(making, undefined).pipe(
        Effect.andThen(Deferred.await(made)),
      );

      const issuing = yield* Effect.forkChild(files.issue(session));
      yield* Deferred.await(making);
      yield* files.forget((entry) => entry.threadId === "thread-1");
      yield* Deferred.succeed(made, undefined);
      expect(yield* Fiber.join(issuing)).toBeUndefined();

      yield* TestClock.adjust("61 minutes");
      expect(attests).toHaveLength(0);
    }).pipe(Effect.provide(layer));
  });

  it.effect("leaves nothing of an `issue` interrupted before its file or its first token", () => {
    const { attests, hooks, layer } = harness();
    hooks.folderFailures = 1;
    return Effect.gen(function* () {
      const files = yield* KitshnAttestFiles.KitshnAttestFiles;
      const making = yield* Deferred.make<void>();
      hooks.makingFolder = Deferred.succeed(making, undefined).pipe(Effect.andThen(Effect.never));
      const folderWait = yield* Effect.forkChild(files.issue(session));
      yield* Deferred.await(making);
      yield* Fiber.interrupt(folderWait);

      hooks.makingFolder = Effect.void;
      hooks.answer = () => Effect.never;
      const { asked } = yield* observe(hooks);
      const signingWait = yield* Effect.forkChild(files.issue(other));
      expect(yield* Queue.take(asked)).toBe(1);
      yield* Fiber.interrupt(signingWait);

      const removed: Array<string> = [];
      hooks.removing = (path) => Effect.sync(() => void removed.push(path));
      yield* files.forget(() => true);
      expect(removed).toEqual([]);
      yield* TestClock.adjust("61 minutes");
      expect(attests).toHaveLength(1);
    }).pipe(Effect.provide(layer));
  });

  it.effect("keeps only the sessions of completed issues, wherever an interruption lands", () => {
    const { attests, hooks, layer } = harness();
    return Effect.gen(function* () {
      const files = yield* KitshnAttestFiles.KitshnAttestFiles;
      const issued: Array<string> = [];
      // A small yield budget moves the interruption across the steps before the first token.
      for (let ops = 1; ops <= 60; ops++) {
        const issuing = yield* Effect.forkChild(
          files
            .issue({ threadId: `thread-${ops}`, providerSessionId: `session-${ops}` })
            .pipe(Effect.provideService(Scheduler.MaxOpsBeforeYield, ops)),
          { startImmediately: true },
        );
        const exit = yield* Fiber.interrupt(issuing).pipe(Effect.andThen(Fiber.await(issuing)));
        if (Exit.isSuccess(exit) && exit.value !== undefined) issued.push(exit.value);
      }

      const removed: Array<string> = [];
      hooks.removing = (path) => Effect.sync(() => void removed.push(path));
      yield* files.forget(() => true);
      expect(removed.toSorted()).toEqual(issued.toSorted());
      const requests = attests.length;
      yield* TestClock.adjust("61 minutes");
      expect(attests).toHaveLength(requests);
    }).pipe(Effect.provide(layer));
  });

  it.effect("a process of an earlier session keeps the identity of its thread", () => {
    const { hooks, layer } = harness();
    return Effect.gen(function* () {
      const registry = yield* makeRegistry;
      const fs = yield* FileSystem.FileSystem;
      const start = (threadId: string) =>
        registry
          .issue({
            threadId: ThreadId.make(threadId),
            providerInstanceId: ProviderInstanceId.make("codex"),
          })
          .pipe(Effect.map(({ config }) => ({ ...config, file: config.kitshnAttestFile! })));
      const removed: Array<string> = [];
      hooks.removing = (path) => Effect.sync(() => void removed.push(path));

      const first = yield* start("thread-1");
      const neighbour = yield* start("thread-2");
      expect(neighbour.file).not.toBe(first.file);
      yield* registry.revokeThread(first.threadId, "replacing");
      // The old provider process can end before or after the new session starts.
      yield* registry.revokeProviderSession(first.providerSessionId);
      expect(yield* fs.readFileString(first.file)).toBe("token-1");
      const second = yield* start("thread-1");
      yield* registry.revokeProviderSession(first.providerSessionId);

      expect(second.file).toBe(first.file);
      expect(removed).not.toContain(first.file);
      expect(yield* fs.readFileString(first.file)).toBe("token-3");
      expect((yield* fs.stat(first.file)).mode & 0o777).toBe(0o600);
      expect(yield* fs.readFileString(neighbour.file)).toBe("token-2");

      yield* registry.revokeProviderSession(second.providerSessionId);
      expect(yield* fs.exists(first.file)).toBe(false);
      expect(yield* fs.exists(neighbour.file)).toBe(true);
      // A later session, such as after an idle unload, brings the same path back.
      expect((yield* start("thread-1")).file).toBe(first.file);
      yield* registry.revokeThread(first.threadId);
      expect(yield* fs.exists(first.file)).toBe(false);
    }).pipe(Effect.provide(layer));
  });

  it.effect("only the newest of two overlapping sessions writes and removes the file", () => {
    const { attests, hooks, layer } = harness();
    return Effect.gen(function* () {
      const files = yield* KitshnAttestFiles.KitshnAttestFiles;
      const fs = yield* FileSystem.FileSystem;
      const signing = yield* Deferred.make<void>();
      hooks.answer = (n) =>
        n === 1 ? Deferred.await(signing).pipe(Effect.andThen(signed(n))) : signed(n);
      const { asked, written } = yield* observe(hooks);

      const slow = yield* Effect.forkChild(files.issue(session));
      expect(yield* Queue.take(asked)).toBe(1);
      const file = yield* files.issue(newer);
      if (file === undefined) return expect.unreachable("no file");
      yield* Deferred.succeed(signing, undefined);
      expect(yield* Fiber.join(slow)).toBe(file);
      expect(yield* fs.readFileString(file)).toBe("token-2");

      yield* files.forget((entry) => entry.providerSessionId === session.providerSessionId);
      expect(yield* Queue.take(written)).toBe(file);
      yield* TestClock.adjust("30 minutes");
      expect(yield* Queue.take(written)).toBe(file);
      expect(yield* fs.readFileString(file)).toBe("token-3");
      expect(attests).toHaveLength(3);
    }).pipe(Effect.provide(layer));
  });

  it.effect("removes the file of a replaced session when the next one never starts", () => {
    const { attests, hooks, layer } = harness();
    return Effect.gen(function* () {
      const files = yield* KitshnAttestFiles.KitshnAttestFiles;
      const fs = yield* FileSystem.FileSystem;
      const file = yield* files.issue(session);
      if (file === undefined) return expect.unreachable("no file");
      const gone = yield* Queue.unbounded<string>();
      hooks.removing = (path) => Queue.offer(gone, path).pipe(Effect.asVoid);

      yield* files.endThread("thread-1", "replacing");
      yield* TestClock.adjust("50 seconds");
      // A second replacement that never starts does not extend the minute of the first.
      yield* files.endThread("thread-1", "replacing");
      expect(yield* fs.exists(file)).toBe(true);
      yield* TestClock.adjust("10 seconds");
      expect(yield* Queue.take(gone)).toBe(file);
      // Waits for the file lock, so the removal is done after it.
      yield* files.issue(other);
      yield* files.endThread("thread-2");
      expect(yield* fs.exists(file)).toBe(false);

      // An interrupted start of the next session ends the thread's last session too.
      yield* files.issue(session);
      yield* files.endThread("thread-1", "replacing");
      hooks.answer = () => Effect.never;
      const { asked } = yield* observe(hooks);
      const starting = yield* Effect.forkChild(files.issue(newer));
      yield* Queue.take(asked);
      yield* Fiber.interrupt(starting);
      expect(yield* fs.exists(file)).toBe(false);
      yield* TestClock.adjust("61 minutes");
      expect(attests).toHaveLength(4);
    }).pipe(Effect.provide(layer));
  });

  it.effect("a removal that waits for the lock spares a session that starts meanwhile", () => {
    const { hooks, layer } = harness();
    return Effect.gen(function* () {
      const files = yield* KitshnAttestFiles.KitshnAttestFiles;
      const fs = yield* FileSystem.FileSystem;
      yield* files.issue(session);
      yield* files.issue(other);
      const removing = yield* Deferred.make<void>();
      const removed = yield* Deferred.make<void>();
      hooks.removing = () =>
        Deferred.succeed(removing, undefined).pipe(Effect.andThen(Deferred.await(removed)));
      const holder = yield* Effect.forkChild(files.endThread("thread-2"));
      yield* Deferred.await(removing);
      const ending = yield* Effect.forkChild(files.endThread("thread-1"), {
        startImmediately: true,
      });
      const starting = yield* Effect.forkChild(files.issue(newer), { startImmediately: true });
      yield* Deferred.succeed(removed, undefined);
      yield* Fiber.join(holder);
      yield* Fiber.join(ending);
      const file = yield* Fiber.join(starting);
      if (file === undefined) return expect.unreachable("no file");
      expect(yield* fs.readFileString(file)).toBe("token-3");
    }).pipe(Effect.provide(layer));
  });

  it.effect("a write of an older session never lands after a newer session starts", () => {
    const { hooks, layer } = harness();
    return Effect.gen(function* () {
      const files = yield* KitshnAttestFiles.KitshnAttestFiles;
      const fs = yield* FileSystem.FileSystem;
      const order: Array<string> = [];
      hooks.answer = (n) =>
        Effect.suspend(() => {
          order.push(`asked ${n}`);
          return n === 1 ? signed(n) : refused;
        });
      hooks.wrote = () => Effect.sync(() => void order.push("written"));
      const renaming = yield* Deferred.make<void>();
      const rename = yield* Deferred.make<void>();
      hooks.renaming = Deferred.succeed(renaming, undefined).pipe(
        Effect.andThen(Deferred.await(rename)),
      );
      const older = yield* Effect.forkChild(files.issue(session));
      yield* Deferred.await(renaming);
      const starting = yield* Effect.forkChild(files.issue(newer), { startImmediately: true });
      yield* Deferred.succeed(rename, undefined);
      const file = yield* Fiber.join(starting);
      if (file === undefined) return expect.unreachable("no file");
      expect(yield* Fiber.join(older)).toBe(file);
      expect(order).toEqual(["asked 1", "written", "asked 2"]);
      expect(yield* fs.readFileString(file)).toBe("token-1");
    }).pipe(Effect.provide(layer));
  });

  it.effect("keeps a valid file when the daemon answers with an empty token", () => {
    const { hooks, layer } = harness();
    return Effect.gen(function* () {
      const files = yield* KitshnAttestFiles.KitshnAttestFiles;
      const fs = yield* FileSystem.FileSystem;
      hooks.answer = (n) =>
        n === 2 ? Effect.succeed({ token: "", exp: 0, externalId: "x" }) : signed(n);
      const { written } = yield* observe(hooks);
      const file = yield* files.issue(session);
      if (file === undefined) return expect.unreachable("no file");
      yield* Queue.take(written);
      const contents: Array<string> = [];
      const wrote = hooks.wrote;
      hooks.wrote = (path) =>
        fs.readFileString(path).pipe(
          Effect.orDie,
          Effect.tap((text) => Effect.sync(() => void contents.push(text))),
          Effect.andThen(wrote(path)),
        );
      const failed = yield* Deferred.make<void>();
      hooks.logged = (message) => {
        if (message.includes("retrying")) Deferred.doneUnsafe(failed, Effect.void);
      };
      yield* TestClock.adjust("30 minutes");
      yield* Effect.raceFirst(Deferred.await(failed), Queue.take(written));
      expect(yield* fs.readFileString(file)).toBe("token-1");
      yield* TestClock.adjust("5 seconds");
      yield* Queue.take(written);
      expect(contents).toEqual(["token-3"]);
    }).pipe(Effect.provide(layer));
  });

  it.effect("drops a session whose `issue` is interrupted while it waits for the lock", () => {
    const { attests, hooks, layer } = harness();
    return Effect.gen(function* () {
      const files = yield* KitshnAttestFiles.KitshnAttestFiles;
      const connection = yield* KitshnConnection.KitshnConnection;
      const live = yield* connection.current;
      yield* files.issue(other);
      // A held removal keeps the file lock, so the next `issue` waits for it.
      const removing = yield* Deferred.make<void>();
      const removed = yield* Deferred.make<void>();
      hooks.removing = () =>
        Deferred.succeed(removing, undefined).pipe(Effect.andThen(Deferred.await(removed)));
      const forgetting = yield* Effect.forkChild(
        files.forget((entry) => entry.threadId === "thread-2"),
      );
      yield* Deferred.await(removing);

      yield* connection.attach(null);
      const issuing = yield* Effect.forkChild(files.issue(session), { startImmediately: true });
      const interrupting = yield* Effect.forkChild(Fiber.interrupt(issuing), {
        startImmediately: true,
      });
      yield* Deferred.succeed(removed, undefined);
      yield* Fiber.join(forgetting);
      yield* Fiber.join(interrupting);
      expect(Exit.hasInterrupts(yield* Fiber.await(issuing))).toBe(true);

      const found: Array<string> = [];
      hooks.removing = (path) => Effect.sync(() => void found.push(path));
      yield* files.forget(() => true);
      expect(found).toEqual([]);
      yield* connection.attach(live);
      yield* TestClock.adjust("61 minutes");
      expect(attests).toHaveLength(1);
    }).pipe(Effect.provide(layer));
  });
});
