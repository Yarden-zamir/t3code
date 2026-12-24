/**
 * Fork: native push to the fork Android APK. Phones register an FCM token and a key; the server
 * sends encrypted FCM data on the events of `pushAttention.ts`. Devices are in
 * `<stateDir>/native-push.json`. With no device it reads no thread; with no key it sends nothing.
 */
import {
  NativePushError,
  type NativePushRegisterInput,
  type NativePushTestResult,
} from "@t3tools/contracts/nativePush";
import { TrimmedNonEmptyString } from "@t3tools/contracts/baseSchemas";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import {
  decodeFcmServiceAccount,
  ENCRYPTED_PUSH_KIND,
  encryptPushData,
  type FcmAccessToken,
  type FcmServiceAccount,
  fetchFcmAccessToken,
  isPushKey,
  sendFcmData,
} from "@t3tools/shared/fcmPush";
import { fromJsonStringPretty, fromLenientJson } from "@t3tools/shared/schemaJson";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import type * as Scope from "effect/Scope";

import * as ServerSecretStore from "../../auth/ServerSecretStore.ts";
import * as ServerConfig from "../../config.ts";
import { type AttentionNotice, makeAttentionWatcher } from "../pushAttention.ts";

export const SERVICE_ACCOUNT_SECRET_NAME = "fcm-service-account";

/** The phone drops a message older than 10 minutes (`AgentNotifications.MAX_MESSAGE_AGE_MS`). */
const TTL_SECONDS = 600;
/** A token this close to its expiry is fetched again. */
const TOKEN_MARGIN_SECONDS = 300;

const SavedDevice = Schema.Struct({
  deviceId: TrimmedNonEmptyString,
  token: TrimmedNonEmptyString,
  key: TrimmedNonEmptyString,
});
type SavedDevice = typeof SavedDevice.Type;
const SavedState = Schema.Struct({ devices: Schema.Array(SavedDevice) });
const decodeSavedState = Schema.decodeUnknownEffect(fromLenientJson(SavedState));
const encodeSavedState = Schema.encodeEffect(fromJsonStringPretty(SavedState));

const truncate = (text: string, characters: number) => {
  const all = Array.from(text);
  return all.length <= characters ? text : `${all.slice(0, characters - 1).join("")}…`;
};

/**
 * The data map that `AgentNotifications.showAlert` in the native module reads. One alert per
 * thread: a new one replaces the last. Text is cut so that the encrypted message stays within
 * the 4 KB data limit of FCM.
 */
function nativePushData(
  notice: AttentionNotice,
  deviceId: string,
  nowMs: number,
): Record<string, string> {
  const group = `${notice.environmentId}/${notice.thread.id}`;
  return {
    device_id: deviceId,
    updated_at: String(nowMs),
    alert_id: `${group}/${notice.key}`,
    alert_group: group,
    alert_title: truncate(notice.title, 120),
    alert_body: truncate(notice.thread.title, 400),
    // The same path as `projectThreadAwarenessV2` gives the relay.
    alert_path: `/threads/${encodeURIComponent(notice.environmentId)}/${encodeURIComponent(notice.thread.id)}`,
  };
}

export class NativePush extends Context.Service<
  NativePush,
  {
    readonly register: (input: NativePushRegisterInput) => Effect.Effect<void, NativePushError>;
    readonly unregister: (deviceId: string) => Effect.Effect<void, NativePushError>;
    readonly test: (deviceId: string) => Effect.Effect<NativePushTestResult, NativePushError>;
    readonly start: () => Effect.Effect<void, never, Scope.Scope>;
  }
>()("t3/fork/nativePush/NativePush") {}

const make = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const secrets = yield* ServerSecretStore.ServerSecretStore;
  const statePath = path.join(config.stateDir, "native-push.json");

  // A broken file must not stop the server. It starts with no device and logs why.
  const savedOnDisk = yield* fileSystem.readFileString(statePath).pipe(
    Effect.flatMap(decodeSavedState),
    Effect.map((saved) => saved.devices),
    Effect.catch((cause) =>
      fileSystem.exists(statePath).pipe(
        Effect.orElseSucceed(() => false),
        Effect.flatMap((exists) =>
          exists
            ? Effect.logWarning("Native push state file is unreadable; starting empty.", {
                path: statePath,
                cause: String(cause),
              })
            : Effect.void,
        ),
        Effect.as([]),
      ),
    ),
  );
  const devices = yield* Ref.make<ReadonlyArray<SavedDevice>>(savedOnDisk);
  const writes = yield* Semaphore.make(1);

  const updateDevices = (
    update: (current: ReadonlyArray<SavedDevice>) => ReadonlyArray<SavedDevice>,
  ) =>
    writes.withPermits(1)(
      Effect.gen(function* () {
        const next = update(yield* Ref.get(devices));
        yield* encodeSavedState({ devices: next }).pipe(
          Effect.flatMap((contents) =>
            writeFileStringAtomically({ filePath: statePath, contents }),
          ),
          Effect.mapError(
            (cause) => new NativePushError({ operation: "save-devices", detail: String(cause) }),
          ),
          Effect.provideService(FileSystem.FileSystem, fileSystem),
          Effect.provideService(Path.Path, path),
        );
        yield* Ref.set(devices, next);
      }),
    );
  const removeDevice = (deviceId: string) =>
    updateDevices((current) => current.filter((entry) => entry.deviceId !== deviceId));

  // Read at each send, so a key that `t3 native-push set-key` stores works without a restart.
  let missingKeyLogged = false;
  const readAccount: Effect.Effect<
    Option.Option<{ readonly text: string; readonly account: FcmServiceAccount }>,
    NativePushError
  > = Effect.gen(function* () {
    const saved = yield* secrets
      .get(SERVICE_ACCOUNT_SECRET_NAME)
      .pipe(
        Effect.mapError(
          (cause) => new NativePushError({ operation: "authorize", detail: cause.message }),
        ),
      );
    if (Option.isNone(saved)) {
      if (!missingKeyLogged) {
        missingKeyLogged = true;
        yield* Effect.logWarning(
          "Native push has no FCM service account. Run `t3 native-push set-key` to send pushes.",
        );
      }
      return Option.none();
    }
    missingKeyLogged = false;
    const text = new TextDecoder().decode(saved.value);
    const account = yield* Effect.try({
      try: () => decodeFcmServiceAccount(text),
      catch: (cause) => new NativePushError({ operation: "authorize", detail: String(cause) }),
    });
    return Option.some({ text, account });
  });

  const cachedToken = yield* Ref.make<{
    readonly accountText: string;
    readonly token: FcmAccessToken;
  } | null>(null);
  const accessToken = Effect.fn("NativePush.accessToken")(function* (
    accountText: string,
    account: FcmServiceAccount,
  ) {
    const nowSeconds = Math.floor((yield* Clock.currentTimeMillis) / 1000);
    const cached = yield* Ref.get(cachedToken);
    if (
      cached !== null &&
      cached.accountText === accountText &&
      cached.token.expiresAt - TOKEN_MARGIN_SECONDS > nowSeconds
    ) {
      return cached.token.token;
    }
    const token = yield* Effect.tryPromise({
      try: () => fetchFcmAccessToken(account, nowSeconds),
      catch: (cause) => new NativePushError({ operation: "authorize", detail: String(cause) }),
    });
    yield* Ref.set(cachedToken, { accountText, token });
    return token.token;
  });

  const deliver = Effect.fn("NativePush.deliver")(function* (
    device: SavedDevice,
    data: Readonly<Record<string, string>>,
  ) {
    const loaded = yield* readAccount;
    if (Option.isNone(loaded)) return "no-key" as const;
    const bearer = yield* accessToken(loaded.value.text, loaded.value.account);
    const result = yield* Effect.tryPromise({
      try: async () => {
        const encrypted = await encryptPushData(device.key, data);
        return sendFcmData({
          account: loaded.value.account,
          accessToken: bearer,
          deviceToken: device.token,
          data: { t3_kind: ENCRYPTED_PUSH_KIND, device_id: device.deviceId, ...encrypted },
          ttlSeconds: TTL_SECONDS,
        });
      },
      catch: (cause) => new NativePushError({ operation: "send", detail: String(cause) }),
    });
    if (result === "unauthorized") {
      yield* Ref.set(cachedToken, null);
      return yield* new NativePushError({
        operation: "send",
        detail: "FCM refused the access token. The next push fetches a new one.",
      });
    }
    if (result === "gone") yield* removeDevice(device.deviceId);
    return result;
  });

  const start = yield* makeAttentionWatcher({
    name: "Native push",
    hasTargets: Ref.get(devices).pipe(Effect.map((targets) => targets.length > 0)),
    notify: Effect.fn("NativePush.notify")(function* (notice) {
      const nowMs = yield* Clock.currentTimeMillis;
      yield* Effect.forEach(
        yield* Ref.get(devices),
        (device) =>
          deliver(device, nativePushData(notice, device.deviceId, nowMs)).pipe(
            Effect.catch((error) =>
              Effect.logWarning("Native push delivery failed", { detail: error.message }),
            ),
          ),
        { concurrency: "unbounded", discard: true },
      );
    }),
  });

  return NativePush.of({
    register: Effect.fn("NativePush.register")(function* (input) {
      if (!isPushKey(input.key)) {
        return yield* new NativePushError({
          operation: "register",
          detail: "The key must be 32 bytes as base64.",
        });
      }
      const entry = { deviceId: input.deviceId, token: input.token, key: input.key };
      const current = (yield* Ref.get(devices)).find((saved) => saved.deviceId === entry.deviceId);
      // Each connection registers again. Write only a change.
      if (current?.token === entry.token && current.key === entry.key) return;
      yield* updateDevices((saved) => [
        // A reinstalled app keeps its FCM token but has a new device id.
        ...saved.filter(
          (other) => other.deviceId !== entry.deviceId && other.token !== entry.token,
        ),
        entry,
      ]);
    }),
    unregister: Effect.fn("NativePush.unregister")(function* (deviceId) {
      if ((yield* Ref.get(devices)).some((entry) => entry.deviceId === deviceId)) {
        yield* removeDevice(deviceId);
      }
    }),
    test: Effect.fn("NativePush.test")(function* (deviceId) {
      const target = (yield* Ref.get(devices)).find((entry) => entry.deviceId === deviceId);
      if (target === undefined) return { result: "unknown-device" as const };
      const nowMs = yield* Clock.currentTimeMillis;
      const result = yield* deliver(target, {
        device_id: deviceId,
        updated_at: String(nowMs),
        alert_id: `test/${nowMs}`,
        alert_group: "test",
        alert_title: "T3 Code",
        alert_body: "Notifications from this server work on this device.",
        alert_path: "/",
      });
      return { result };
    }),
    start,
  });
});

export const layer = Layer.effect(NativePush, make);

/** Starts the thread watcher. */
export const layerWorker = Layer.effectDiscard(
  NativePush.pipe(Effect.flatMap((service) => service.start())),
);
