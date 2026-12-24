// oxlint-disable-next-line effecttsgo/node-builtin-import -- Effect Crypto has no generateKeyPairSync.
import * as NodeCrypto from "node:crypto";
import * as NodeURL from "node:url";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { DEFAULT_TERMINAL_ID } from "@t3tools/contracts/terminal";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { TERMINAL_THREAD_INSTANCE_ID } from "@t3tools/contracts/forkTerminalThreads";
import { decryptPushData, type EncryptedPushData } from "@t3tools/shared/fcmPush";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as References from "effect/References";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import { describe, expect, vi } from "vite-plus/test";

import * as ServerSecretStore from "../../auth/ServerSecretStore.ts";
import * as ServerConfig from "../../config.ts";
import * as ServerEnvironment from "../../environment/ServerEnvironment.ts";
import { liveThreadShell } from "../../mcp/McpToolAccess.testkit.ts";
import * as ThreadManagement from "../../orchestration-v2/ThreadManagementService.ts";
import * as TerminalManager from "../../terminal/Manager.ts";
import * as NativePush from "./NativePush.ts";

const KEY = btoa(String.fromCharCode(...new Uint8Array(32).fill(7)));

const SENTINEL = "private-push-c046a736-6efe-4dc3-907d-ed14798332ea";
const BELL_AT = "2026-12-04T00:00:00.000Z";

const nativePushIn = (
  baseDir: string,
  delivery?: { account: Uint8Array; finished: Deferred.Deferred<void> },
) =>
  Layer.build(
    NativePush.layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          ServerConfig.layerTest(process.cwd(), baseDir).pipe(Layer.provide(NodeServices.layer)),
          Layer.mock(ServerSecretStore.ServerSecretStore)({
            get: (name) =>
              delivery && name === NativePush.SERVICE_ACCOUNT_SECRET_NAME
                ? Effect.succeedSome(delivery.account)
                : Effect.succeedNone,
          }),
          Layer.mock(ServerEnvironment.ServerEnvironment)({
            getEnvironmentId: Effect.succeed(EnvironmentId.make("env 1")),
          }),
          Layer.mock(ThreadManagement.ThreadManagementService)({
            streamDomainEvents: Stream.empty,
            getThreadShell: (id) => {
              // The worker reads the next thread only after all sends and their logs finish.
              if (delivery && id === "next") {
                return Deferred.succeed(delivery.finished, undefined).pipe(Effect.as(null));
              }
              return Effect.succeed({
                ...liveThreadShell(id),
                providerInstanceId: TERMINAL_THREAD_INSTANCE_ID,
                title: SENTINEL,
              });
            },
          }),
          Layer.mock(TerminalManager.TerminalManager)({
            subscribeMetadata: (listener) =>
              Effect.forEach(["thread-1", "next"], (threadId) =>
                listener({
                  type: "upsert",
                  terminal: {
                    threadId,
                    terminalId: DEFAULT_TERMINAL_ID,
                    cwd: "/repo",
                    worktreePath: null,
                    status: "running",
                    pid: 1,
                    exitCode: null,
                    exitSignal: null,
                    hasRunningSubprocess: false,
                    label: "zsh",
                    updatedAt: BELL_AT,
                    attention: { kind: "bell", at: BELL_AT },
                  },
                }),
              ).pipe(Effect.as(() => {})),
          }),
          NodeServices.layer,
        ),
      ),
    ),
  ).pipe(Effect.map((services) => Context.get(services, NativePush.NativePush)));

describe("NativePush", () => {
  it.effect("keeps registered devices across a restart and removes them on unregister", () =>
    Effect.gen(function* () {
      const baseDir = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped();
      const first = yield* nativePushIn(baseDir);
      yield* first.register({ deviceId: "phone", token: "fcm-token", key: KEY });

      const restarted = yield* nativePushIn(baseDir);
      // Known device, but no service account in the secret store.
      expect(yield* restarted.test("phone")).toEqual({ result: "no-key" });
      expect(yield* restarted.test("other")).toEqual({ result: "unknown-device" });

      yield* restarted.unregister("phone");
      const again = yield* nativePushIn(baseDir);
      expect(yield* again.test("phone")).toEqual({ result: "unknown-device" });
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("refuses a key that is not 256 bits", () =>
    Effect.gen(function* () {
      const baseDir = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped();
      const service = yield* nativePushIn(baseDir);
      const error = yield* service
        .register({ deviceId: "phone", token: "fcm-token", key: btoa("short") })
        .pipe(Effect.flip);
      expect(error.operation).toBe("register");
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("keeps thread text out of FCM and delivery logs and isolates each phone", () => {
    const logs: string[] = [];
    const logger = Logger.map(Logger.formatJson, (line) => logs.push(line));
    return Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const baseDir = yield* fs.makeTempDirectoryScoped();
      const { privateKey } = NodeCrypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
      const account = new TextEncoder().encode(
        JSON.stringify({
          type: "service_account",
          project_id: "push-test",
          client_email: "push@example.invalid",
          private_key: privateKey.export({ format: "pem", type: "pkcs8" }),
        }),
      );
      const finished = yield* Deferred.make<void>();
      const service = yield* nativePushIn(baseDir, { account, finished });
      const otherKey = btoa(String.fromCharCode(...new Uint8Array(32).fill(8)));
      yield* service.register({ deviceId: "phone", token: "phone-token", key: KEY });
      yield* service.register({ deviceId: "other", token: "other-token", key: otherKey });

      const oauth = "https://oauth2.googleapis.com/token";
      const fcm = "https://fcm.googleapis.com/v1/projects/push-test/messages:send";
      using transport = vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
        if (url === oauth) return Response.json({ access_token: "fake-bearer" });
        if (url !== fcm) throw new Error("Unexpected push endpoint");
        return String(init?.body).includes("other-token")
          ? new Response("unavailable", { status: 503 })
          : Response.json({ name: "messages/1" });
      });
      yield* TestClock.setTime(1_000);
      // One message per test key. Pin its IV so Robolectric consumes the exact bytes.
      const random = crypto.getRandomValues.bind(crypto);
      using _iv = vi
        .spyOn(crypto, "getRandomValues")
        .mockImplementation((bytes) =>
          bytes instanceof Uint8Array && bytes.length === 12 ? bytes.fill(0x19) : random(bytes),
        );
      yield* service.start();
      yield* Deferred.await(finished);

      const wire = transport.mock.calls.map(([url, init]) => ({
        url: String(url),
        method: init?.method,
        headers: Object.fromEntries(new Headers(init?.headers)),
        body: String(init?.body),
      }));
      expect(JSON.stringify(wire)).not.toContain(SENTINEL);
      expect(logs.filter((line) => line.includes("Native push delivery failed"))).toHaveLength(1);
      expect(logs.join("\n")).not.toContain(SENTINEL);
      const sends = wire.filter((request) => request.url === fcm);
      expect(sends).toHaveLength(2);
      const fixture = NodeURL.fileURLToPath(
        new URL(
          "../../../../mobile/modules/t3-agent-notifications/android/src/test/resources/native-push.json",
          import.meta.url,
        ),
      );
      const androidData: unknown = JSON.parse(yield* fs.readFileString(fixture));
      for (const [deviceId, key, wrongKey] of [
        ["phone", KEY, otherKey],
        ["other", otherKey, KEY],
      ] as const) {
        const request = sends.find(({ body }) => body.includes(deviceId + "-token"));
        assert.isDefined(request);
        expect(request.method).toBe("POST");
        expect(request.headers.authorization).toBe("Bearer fake-bearer");
        const payload = JSON.parse(request.body) as { message: { data: EncryptedPushData } };
        const { data } = payload.message;
        expect(payload).toEqual({
          message: {
            token: deviceId + "-token",
            android: { priority: "HIGH", ttl: "600s" },
            data: { t3_kind: "agent_activity_enc", device_id: deviceId, iv: data.iv, ct: data.ct },
          },
        });
        if (deviceId === "phone") expect(data).toEqual(androidData);
        yield* Effect.promise(async () => {
          expect(await decryptPushData(key, data)).toEqual({
            device_id: deviceId,
            updated_at: "1000",
            alert_id: "env 1/thread-1/terminal:" + BELL_AT,
            alert_group: "env 1/thread-1",
            alert_title: "Input needed",
            alert_body: SENTINEL,
            alert_path: "/threads/env%201/thread-1",
          });
          await expect(decryptPushData(wrongKey, data)).rejects.toThrow();
        });
      }
    }).pipe(
      Effect.scoped,
      Effect.provide(Logger.layer([logger])),
      Effect.provideService(References.MinimumLogLevel, "Trace"),
      Effect.provide(NodeServices.layer),
    );
  });
});
