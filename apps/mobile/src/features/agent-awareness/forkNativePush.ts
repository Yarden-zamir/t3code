/**
 * Fork: native push from fork servers to the fork APK, without T3 Connect. The phone registers its
 * FCM token and its own key with each connected server (`nativePush.register`). The native module
 * keeps the key; "on" means that it has one. A new connection or token registers again.
 */
import {
  createEnvironmentRpcCommand,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import * as Notifications from "expo-notifications";

import { connectionAtomRuntime } from "../../connection/runtime";
import { appAtomRegistry } from "../../state/atom-registry";
import { connectedEnvironmentIdsAtom } from "../../state/presentation";
import { clearForkPush, forkPushIdentity } from "./androidNotifications";
import { isForkApk } from "./capabilities";

const registerDevice = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:native-push:register",
  tag: WS_METHODS.nativePushRegister,
  concurrency: { mode: "serial", key: ({ environmentId }) => environmentId },
});
const unregisterDevice = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:native-push:unregister",
  tag: WS_METHODS.nativePushUnregister,
});
const testDevice = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:native-push:test",
  tag: WS_METHODS.nativePushTest,
});

/** The `deviceId|token` that each server last accepted. */
const registered = new Map<EnvironmentId, string>();
let pushToken: string | null = null;
const listeners = new Set<() => void>();
let enabled = false;

export function forkNativePushEnabled(): boolean {
  return enabled;
}

export function subscribeForkNativePush(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function setEnabled(next: boolean): void {
  if (enabled === next) return;
  enabled = next;
  for (const listener of listeners) listener();
}

async function readPushToken(): Promise<string | null> {
  if (pushToken !== null) return pushToken;
  // Fails in a build without google-services.json, which has no Firebase.
  const token = await Notifications.getDevicePushTokenAsync().catch(() => null);
  if (token?.type === "android" && typeof token.data === "string" && token.data.trim()) {
    pushToken = token.data.trim();
  }
  return pushToken;
}

/** Registers with each connected server that does not have this identity and token yet. */
async function sync(): Promise<number> {
  const environmentIds = appAtomRegistry.get(connectedEnvironmentIdsAtom);
  // A server that reconnects registers again: it may have restarted with another state dir.
  for (const environmentId of registered.keys()) {
    if (!environmentIds.includes(environmentId)) registered.delete(environmentId);
  }
  const identity = forkPushIdentity(false);
  setEnabled(identity !== null);
  if (identity === null) return 0;
  const token = await readPushToken();
  if (token === null) return 0;
  const signature = `${identity.deviceId}|${token}`;
  const results = await Promise.all(
    environmentIds.map(async (environmentId) => {
      if (registered.get(environmentId) === signature) return true;
      registered.set(environmentId, signature);
      const result = await runAtomCommand(
        appAtomRegistry,
        registerDevice,
        { environmentId, input: { ...identity, token } },
        { reportFailure: false },
      );
      if (result._tag === "Failure") registered.delete(environmentId);
      return result._tag === "Success";
    }),
  );
  return results.filter(Boolean).length;
}

/** Starts registration in the fork APK. Returns the disposer. */
export function installForkNativePush(): () => void {
  if (!isForkApk()) return () => {};
  const unsubscribe = appAtomRegistry.subscribe(connectedEnvironmentIdsAtom, () => void sync(), {
    immediate: true,
  });
  const tokenSubscription = Notifications.addPushTokenListener((token) => {
    if (token.type !== "android" || typeof token.data !== "string" || !token.data.trim()) return;
    pushToken = token.data.trim();
    void sync();
  });
  return () => {
    unsubscribe();
    tokenSubscription.remove();
  };
}

/**
 * Makes the identity of this phone and registers it. Returns how many servers accepted it, or
 * null when the build has no FCM token (no google-services.json).
 */
export async function enableForkNativePush(): Promise<number | null> {
  forkPushIdentity(true);
  const accepted = await sync();
  return (await readPushToken()) === null ? null : accepted;
}

/** Removes the device from each connected server, then forgets the key, so late pushes fail. */
export async function disableForkNativePush(): Promise<void> {
  const identity = forkPushIdentity(false);
  if (identity !== null) {
    await Promise.all(
      appAtomRegistry
        .get(connectedEnvironmentIdsAtom)
        .map((environmentId) =>
          runAtomCommand(
            appAtomRegistry,
            unregisterDevice,
            { environmentId, input: { deviceId: identity.deviceId } },
            { reportFailure: false },
          ),
        ),
    );
  }
  clearForkPush();
  registered.clear();
  setEnabled(false);
}

export type ForkNativePushTestOutcome =
  | { readonly type: "delivered"; readonly count: number }
  | { readonly type: "failed"; readonly details: ReadonlyArray<string> };

/** Asks each connected server to send a test push. `details` holds the server answers. */
export async function testForkNativePush(): Promise<ForkNativePushTestOutcome> {
  const identity = forkPushIdentity(false);
  if (identity === null) return { type: "failed", details: [] };
  const results = await Promise.all(
    appAtomRegistry
      .get(connectedEnvironmentIdsAtom)
      .map((environmentId) =>
        runAtomCommand(
          appAtomRegistry,
          testDevice,
          { environmentId, input: { deviceId: identity.deviceId } },
          { reportFailure: false },
        ),
      ),
  );
  const details = results.flatMap((result) => {
    if (result._tag === "Success") {
      return result.value.result === "delivered" ? [] : [result.value.result];
    }
    const error = squashAtomCommandFailure(result);
    return [error instanceof Error ? error.message : String(error)];
  });
  const delivered = results.length - details.length;
  return details.length === 0 && delivered > 0
    ? { type: "delivered", count: delivered }
    : { type: "failed", details };
}
