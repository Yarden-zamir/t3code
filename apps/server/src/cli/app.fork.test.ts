// oxlint-disable effecttsgo/node-builtin-import -- The stand-in app listens on the socket of the command, and the fixture is a real Git repository.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeNet from "node:net";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import type { DesktopAppActivationRequest } from "@t3tools/contracts/desktopAppActivation";
import { resolveDesktopAppControlAddress } from "@t3tools/shared/desktopAppControl";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NetService from "@t3tools/shared/Net";
import * as Clock from "effect/Clock";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as CliError from "effect/cli/CliError";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import { vi } from "vite-plus/test";

import { runCliWith } from "../binCli.ts";

const layer = Layer.mergeAll(
  NodeServices.layer,
  NodeCrypto.layer,
  NetService.layer,
  FetchHttpClient.layer,
  ConfigProvider.layer(ConfigProvider.fromEnv({ env: {} })),
);

const git = (...args: string[]) =>
  NodeChildProcess.execFileSync("git", args, {
    stdio: "ignore",
    env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" },
  });

/** An app that answers like the one of `answer`, on the socket for `baseDir`. */
const standInApp = Effect.fn(function* (
  baseDir: string,
  answer: (request: DesktopAppActivationRequest) => Record<string, unknown>,
  state: "userdata" | "dev" = "userdata",
) {
  const { address, directory } = resolveDesktopAppControlAddress({
    stateDir: NodePath.join(baseDir, state),
    platform: yield* HostProcess.Platform,
    tempDir: NodeOS.tmpdir(),
    userId: yield* HostProcess.UserId,
    joinPath: NodePath.join,
  });
  if (directory !== null) NodeFS.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const received: DesktopAppActivationRequest[] = [];
  yield* Effect.acquireRelease(
    Effect.callback<NodeNet.Server>((resume) => {
      const server = NodeNet.createServer((socket) => {
        let buffer = "";
        socket.on("data", (chunk) => {
          buffer += String(chunk);
          if (!buffer.includes("\n")) return;
          const request = JSON.parse(buffer) as DesktopAppActivationRequest;
          received.push(request);
          const { requestId } = request;
          const opened = { ok: true, projectId: "project-1", threadId: "thread-1" };
          const response = { version: 1, requestId, ...opened, ...answer(request) };
          socket.end(`${JSON.stringify(response)}\n`);
        });
      });
      server.listen(address, () => resume(Effect.succeed(server)));
    }),
    (server) => Effect.callback<void>((resume) => void server.close(() => resume(Effect.void))),
  );
  return received;
});

const fixture = Effect.gen(function* () {
  const folder = yield* Effect.acquireRelease(
    Effect.sync(() =>
      NodeFS.realpathSync(NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-app-truth-"))),
    ),
    (path) => Effect.sync(() => NodeFS.rmSync(path, { recursive: true, force: true })),
  );
  const clone = NodePath.join(folder, "clone");
  const topic = NodePath.join(folder, "topic");
  git("init", "-q", "-b", "main", clone);
  const identity = ["-c", "user.name=t", "-c", "user.email=t@example.invalid"];
  git("-C", clone, ...identity, "commit", "-q", "--allow-empty", "-m", "x");
  git("-C", clone, "worktree", "add", "-q", "-b", "topic", topic);
  const baseDir = NodePath.join(folder, "home");
  const app = (path: string) => runCliWith(["app", path, "--base-dir", baseDir], { version: "0" });
  return { folder, clone, topic, baseDir, app };
});

it.layer(layer)("t3 app and the version of the app", (it) => {
  it.effect("says that an older app did not confirm the worktree, and names what it knows", () =>
    Effect.gen(function* () {
      const { clone, topic, baseDir, app } = yield* fixture;
      const received = yield* standInApp(baseDir, () => ({}));

      NodeFS.mkdirSync(NodePath.join(topic, "src"));
      const error = yield* app(NodePath.join(topic, "src")).pipe(Effect.flip);
      const message = CliError.getUserMessage(error) ?? String(error);
      expect(message).toContain(`the worktree ${topic}.`);
      expect(message).toContain(clone);
      expect(message).toMatch(/update/i);
      expect(received).toHaveLength(1);
      // An older app opens a plain folder and a main checkout as asked.
      yield* app(clone);
    }).pipe(Effect.scoped),
  );

  it.effect("succeeds when the app confirms the worktree", () =>
    Effect.gen(function* () {
      const { topic, baseDir, app } = yield* fixture;
      const received = yield* standInApp(baseDir, (request) => ({
        openedPath: request.checkout?.worktreePath,
      }));

      yield* Effect.acquireRelease(
        Effect.sync(() => vi.useFakeTimers({ toFake: ["Date"], now: 1_000_000 })),
        () => Effect.sync(() => vi.useRealTimers()),
      );
      yield* app(topic);
      // The window opens nothing once this command gave up, which is after 17 seconds.
      expect(received[0]?.expiresAt).toBe(1_000_000 + 16_000);
      expect(received.map((request) => request.checkout?.worktreePath)).toEqual([topic]);
    }).pipe(Effect.scoped),
  );

  it.effect("says after a timeout that the project may be there, and that it can run again", () =>
    Effect.gen(function* () {
      const { topic, baseDir, app } = yield* fixture;
      yield* standInApp(baseDir, () => ({ ok: false, code: "request-timeout", message: "late" }));
      const error = String(yield* app(topic).pipe(Effect.flip));
      expect(error).toContain("may already be in the list");
      expect(error).toContain("again");
    }).pipe(Effect.scoped),
  );

  it.effect("names the worktree that the app could not open", () =>
    Effect.gen(function* () {
      const { topic, baseDir, app } = yield* fixture;
      yield* standInApp(baseDir, () => ({ ok: false, code: "thread-open-failed", message: "no" }));
      const error = yield* app(topic).pipe(Effect.flip);
      expect(String(error)).toContain(`could not open ${topic} `);
    }).pipe(Effect.scoped),
  );

  it.effect("asks the app for nothing when the folder does not exist", () =>
    Effect.gen(function* () {
      const { folder, baseDir, app } = yield* fixture;
      const received = yield* standInApp(baseDir, () => ({}));
      const deleted = NodePath.join(folder, "deleted");

      const error = yield* app(deleted).pipe(Effect.flip);
      expect(CliError.getUserMessage(error)).toContain(`${deleted} does not exist`);
      expect(received).toEqual([]);
    }).pipe(Effect.scoped),
  );
});

// The timer of a connection starts with it, and so must its deadline: on a Mac the command asks
// for the socket of the installed app for over a second, before it asks a development build.
it.live("gives a connection after retries its full time", () =>
  Effect.gen(function* () {
    const { folder } = yield* fixture;
    const clock = yield* Clock.Clock;
    const connected: number[] = [];
    const received = yield* standInApp(
      NodePath.join(folder, ".t3"),
      () => {
        connected.push(clock.currentTimeMillisUnsafe());
        return {};
      },
      "dev",
    );
    yield* runCliWith(["app", folder], { version: "0" }).pipe(
      Effect.provideService(HostProcess.HomeDirectory, folder),
    );
    expect(received[0]!.expiresAt! - connected[0]!).toBeGreaterThan(15_000);
  }).pipe(
    Effect.scoped,
    Effect.provideService(HostProcess.Platform, "darwin"),
    Effect.provide(layer),
  ),
);
