import { notSharedNotice, sharedKeys } from "@t3tools/client-runtime/fork/saveForAll";
import { type AtomCommandOptions, runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { SaveForAllInput, SaveForAllResult } from "@t3tools/contracts/forkSaveForAll";
import type { SettingValues } from "@t3tools/contracts/machineMap";
import type { ServerSettingsPatch } from "@t3tools/contracts/settings";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { getMessages } from "gt-react";

import { toastManager } from "../components/ui/toast";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { readEnvironment } from "../state/environments";
import { readMachineMapState, saveForAllMachines } from "../state/machineMap";
import { serverEnvironment } from "../state/server";

/** The open notices by setting. A newer save of the setting ends the offer of the old value. */
const notices = new Map<string, ReturnType<typeof toastManager.add>>();

async function notify(
  keys: ReadonlyArray<string>,
  status: SaveForAllResult["status"] | "older",
  tryAgain?: () => void,
) {
  const notice = notSharedNotice(keys, status, await getMessages());
  for (const key of keys) {
    toastManager.close(notices.get(key));
    notices.delete(key);
  }
  if (notice === null) return;
  const id = toastManager.add({
    type: "warning",
    title: notice.title,
    description: notice.description,
    ...(notice.tryAgain === null
      ? {}
      : { timeout: 0, actionProps: { children: notice.tryAgain, onClick: tryAgain } }),
  });
  for (const key of keys) notices.set(key, id);
}

const canSaveForAll = (environmentId: EnvironmentId) =>
  readEnvironment(environmentId)?.serverConfig?.environment.capabilities.saveForAll === true;

function notifyOlder(environmentId: EnvironmentId, keys: ReadonlyArray<string>) {
  if (readMachineMapState(environmentId)?.joined === true) void notify(keys, "older");
}

/**
 * Fork, MM-411: one save that `environmentId` also publishes to kitshn. Null on an older server:
 * the caller saves as usual, and the user learns that nothing was shared.
 */
export function saveForAll(
  environmentId: EnvironmentId,
  input: SaveForAllInput,
  options?: AtomCommandOptions,
) {
  if (!canSaveForAll(environmentId)) {
    // oxlint-disable-next-line t3code/no-rpc-permission-bypass -- the client settings, not an RPC client.
    const written = input.patch ?? input.client ?? { keybindings: true };
    notifyOlder(environmentId, Object.keys(written));
    return null;
  }
  const target = { environmentId, input };
  const save = runAtomCommand(appAtomRegistry, saveForAllMachines, target, {
    reportFailure: false,
    ...options,
  });
  void save.then((result) => {
    if (result._tag !== "Success") return;
    const { status, share } = result.value;
    const retry = () => void saveForAll(environmentId, { retry: share });
    void notify(sharedKeys(share), status, retry);
  });
  return save;
}

/** A slider saves at each step. The other machines get one change after this pause. */
const SHARE_PAUSE_MS = 1_000;
let waiting: { readonly environmentId: EnvironmentId; readonly values: SettingValues } | null =
  null;
let pause: ReturnType<typeof setTimeout> | undefined;

function shareWaiting() {
  clearTimeout(pause);
  const share = waiting;
  waiting = null;
  if (share !== null) void saveForAll(share.environmentId, { client: share.values });
}
globalThis.addEventListener?.("pagehide", shareWaiting);

/** Shares settings that this app stored for all machines, with the last value of each setting. */
export function shareAppSettings(environmentId: EnvironmentId, values: SettingValues) {
  if (waiting?.environmentId !== environmentId) shareWaiting();
  waiting = { environmentId, values: { ...waiting?.values, ...values } };
  clearTimeout(pause);
  pause = setTimeout(shareWaiting, SHARE_PAUSE_MS);
}

/** `serverEnvironment.updateSettings` for all machines. */
export async function updateSettingsForAll(
  request: {
    readonly environmentId: EnvironmentId;
    readonly input: { readonly patch: ServerSettingsPatch };
  },
  options?: AtomCommandOptions,
) {
  const { patch } = request.input;
  // The usual save checks SSH hosts, and they belong to one machine.
  const saved =
    patch.deviceHosts === undefined ? saveForAll(request.environmentId, { patch }, options) : null;
  if (saved !== null) {
    const result = await saved;
    return result._tag === "Success"
      ? AsyncResult.success(result.value.settings!)
      : AsyncResult.failure(result.cause);
  }
  return runAtomCommand(appAtomRegistry, serverEnvironment.updateSettings, request, options);
}
