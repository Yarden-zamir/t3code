/** Fork: push from the user's own servers, for this phone. The logic is in client-runtime. */
import { createNativePush, type NativePushIdentity } from "@t3tools/client-runtime/fork/nativePush";
import {
  type AtomCommand,
  createEnvironmentRpcCommand,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import { Platform } from "nitro-ui-core";

import { connectionAtomRuntime } from "../../connection/runtime.ts";
import { onAppStateChange } from "../../platform/deviceSignals.ts";
import { randomUUID, t3Platform } from "../../platform/native.ts";
import { whenLaunchSettled } from "../../platform/startupTrace.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { connectedEnvironmentIdsAtom } from "../../state/threadList.ts";

/** `ForkNativePush.kt` reads this item too, to decrypt while JavaScript does not run. */
const IDENTITY_KEY = "t3code.fork-native-push.v1";
const TOKEN_WAIT_MS = 15_000;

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

function loadIdentity(): NativePushIdentity | null {
  const saved = t3Platform().getSecureItem(IDENTITY_KEY);
  return saved ? (JSON.parse(saved) as NativePushIdentity) : null;
}

function createIdentity(): NativePushIdentity {
  const key = new Uint8Array(t3Platform().randomBytes(32));
  const identity = { deviceId: randomUUID(), key: btoa(String.fromCharCode(...key)) };
  t3Platform().setSecureItem(IDENTITY_KEY, JSON.stringify(identity));
  return identity;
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
  identity: {
    load: loadIdentity,
    create: createIdentity,
    clear: () => t3Platform().removeSecureItem(IDENTITY_KEY),
  },
  readToken,
  register: async (environmentId, input) =>
    void (await run(registerDevice, { environmentId, input })),
  unregister: async (environmentId, input) =>
    void (await run(unregisterDevice, { environmentId, input })),
  test: (environmentId, input) => run(testDevice, { environmentId, input }),
});

/** Registers on each new connection and on return to the app, which picks up a new FCM token. */
export function installForkNativePush(): () => void {
  if (!supportsNativePush) return () => {};
  const sync = () => void whenLaunchSettled().then(nativePush.sync);
  const stopConnections = appAtomRegistry.subscribe(connectedEnvironmentIdsAtom, sync, {
    immediate: true,
  });
  const stopAppState = onAppStateChange((state) => {
    if (state === "active") sync();
  });
  return () => {
    stopConnections();
    stopAppState();
  };
}
