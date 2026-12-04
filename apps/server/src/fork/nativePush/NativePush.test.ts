import * as NodeServices from "@effect/platform-node/NodeServices";
import { it } from "@effect/vitest";
import { EnvironmentId, type OrchestrationV2ThreadShell, ThreadId } from "@t3tools/contracts";
import { decryptPushData, encryptPushData } from "@t3tools/shared/fcmPush";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import { describe, expect } from "vite-plus/test";

import * as ServerSecretStore from "../../auth/ServerSecretStore.ts";
import * as ServerConfig from "../../config.ts";
import * as ServerEnvironment from "../../environment/ServerEnvironment.ts";
import * as ThreadManagement from "../../orchestration-v2/ThreadManagementService.ts";
import * as TerminalManager from "../../terminal/Manager.ts";
import * as NativePush from "./NativePush.ts";

const KEY = btoa(String.fromCharCode(...new Uint8Array(32).fill(7)));

const nativePushIn = (baseDir: string) =>
  Layer.build(
    NativePush.layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          ServerConfig.layerTest(process.cwd(), baseDir).pipe(Layer.provide(NodeServices.layer)),
          Layer.mock(ServerSecretStore.ServerSecretStore)({
            get: () => Effect.succeedNone,
          }),
          Layer.mock(ServerEnvironment.ServerEnvironment)({}),
          Layer.mock(ThreadManagement.ThreadManagementService)({}),
          Layer.mock(TerminalManager.TerminalManager)({}),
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
});

describe("nativePushData", () => {
  it.effect("encrypts an alert that the phone decrypts with its key", () =>
    Effect.promise(async () => {
      const data = NativePush.nativePushData(
        {
          environmentId: EnvironmentId.make("env 1"),
          thread: {
            id: ThreadId.make("thread-1"),
            title: "Fix the build",
          } as OrchestrationV2ThreadShell,
          title: "Input needed",
          key: "waiting_for_input:2026-12-04T00:00:00.000Z",
        },
        "phone",
        1_000,
      );
      expect(data).toEqual({
        device_id: "phone",
        updated_at: "1000",
        alert_id: "env 1/thread-1/waiting_for_input:2026-12-04T00:00:00.000Z",
        alert_group: "env 1/thread-1",
        alert_title: "Input needed",
        alert_body: "Fix the build",
        alert_path: "/threads/env%201/thread-1",
      });
      const encrypted = await encryptPushData(KEY, data);
      expect(await decryptPushData(KEY, encrypted)).toEqual(data);
      const otherKey = btoa(String.fromCharCode(...new Uint8Array(32).fill(8)));
      await expect(decryptPushData(otherKey, encrypted)).rejects.toThrow();
    }),
  );
});
