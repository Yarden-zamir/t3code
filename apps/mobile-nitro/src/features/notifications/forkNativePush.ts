/** Fork: push from the user's own servers, for this phone. The logic is in client-runtime. */
import { createNativePush, type NativePushMachines } from "@t3tools/client-runtime/fork/nativePush";
import {
  type AtomCommand,
  createEnvironmentRpcCommand,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import { Platform } from "nitro-ui-core";

import { connectionAtomRuntime } from "../../connection/runtime.ts";
import { onAppStateChange } from "../../platform/deviceSignals.ts";
import { randomUUID, t3Platform } from "../../platform/native.ts";
import { whenLaunchSettled } from "../../platform/startupTrace.ts";
import { environmentCatalog } from "../../state/environmentCatalog.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { connectedEnvironmentIdsAtom } from "../../state/threadList.ts";

/** `ForkNativePush.kt` reads this item too, to decrypt while JavaScript does not run. */
const MACHINES_KEY = "t3code.fork-native-push.v1";
const TOKEN_WAIT_MS = 15_000;
const LEAVE_WAIT_MS = 1_000;

/** iOS would need a push certificate on each server. */
export const supportsNativePush = Platform.OS === "android";

const registerDevice = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "nitro:native-push:register",
  tag: WS_METHODS.nativePushRegister,
});
const unregisterDevice = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "nitro:native-push:unregister",
  tag: WS_METHODS.nativePushUnregister,
});
const testDevice = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "nitro:native-push:test",
  tag: WS_METHODS.nativePushTest,
});

async function run<W, A, E>(command: AtomCommand<W, A, E>, input: W): Promise<A> {
  const result = await runAtomCommand(appAtomRegistry, command, input, { reportFailure: false });
  if (result._tag === "Failure") throw squashAtomCommandFailure(result);
  return result.value;
}

function load(): NativePushMachines | null {
  const saved = t3Platform().getSecureItem(MACHINES_KEY);
  return saved ? (JSON.parse(saved) as NativePushMachines) : null;
}

function save(machines: NativePushMachines | null): void {
  if (machines === null) t3Platform().removeSecureItem(MACHINES_KEY);
  else t3Platform().setSecureItem(MACHINES_KEY, JSON.stringify(machines));
}

function readToken(): Promise<string> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Firebase did not answer.")), TOKEN_WAIT_MS);
    t3Platform()
      .registerForPushNotifications()
      .then(resolve, reject)
      .finally(() => clearTimeout(timer));
  });
}

export const nativePush = createNativePush({
  connectedEnvironmentIds: () => appAtomRegistry.get(connectedEnvironmentIdsAtom),
  savedEnvironmentIds: () => {
    const { isReady, entries } = appAtomRegistry.get(environmentCatalog.catalogValueAtom);
    return isReady ? new Set(entries.keys()) : null;
  },
  load,
  save,
  newIdentity: () => ({
    deviceId: randomUUID(),
    key: btoa(String.fromCharCode(...new Uint8Array(t3Platform().randomBytes(32)))),
  }),
  readToken,
  register: async (environmentId, input) =>
    void (await run(registerDevice, { environmentId, input })),
  unregister: async (environmentId, input) =>
    void (await run(unregisterDevice, { environmentId, input })),
  test: (environmentId, input) => run(testDevice, { environmentId, input }),
});

/** Before a removal: its connection closes with it, so the server gets a moment to answer. */
export const leaveMachine = (environmentId: EnvironmentId): Promise<unknown> =>
  Promise.race([
    nativePush.leave(environmentId),
    new Promise((resolve) => setTimeout(resolve, LEAVE_WAIT_MS)),
  ]);

/**
 * Follows connections and removed machines. A return to the app also picks up a new FCM token.
 * Limit: a token that changes while the app stays open waits for the next of these events, because
 * the native side has no event for it.
 */
export function installForkNativePush(): () => void {
  if (!supportsNativePush) return () => {};
  const sync = () => {
    nativePush.observe();
    void whenLaunchSettled().then(nativePush.sync);
  };
  const stops = [
    appAtomRegistry.subscribe(connectedEnvironmentIdsAtom, sync, { immediate: true }),
    appAtomRegistry.subscribe(environmentCatalog.catalogValueAtom, sync),
    onAppStateChange((state) => {
      if (state === "active") sync();
    }),
  ];
  return () => stops.forEach((stop) => stop());
}
