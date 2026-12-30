import {
  createSharePause,
  notSharedNotice,
  type NotSharedReason,
  sharedKeys,
  withoutKeys,
} from "@t3tools/client-runtime/fork/saveForAll";
import { type AtomCommandOptions, runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { SaveForAllInput, SharedSave } from "@t3tools/contracts/forkSaveForAll";
import {
  isMachineLocalSetting,
  type SettingScope,
  type SettingValues,
} from "@t3tools/contracts/machineMap";
import type { ServerSettingsPatch } from "@t3tools/contracts/settings";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { getMessages, type M } from "gt-react";

import { toastManager } from "../components/ui/toast";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { readEnvironment } from "../state/environments";
import { readMachineMapState, saveForAllMachines } from "../state/machineMap";
import { serverEnvironment } from "../state/server";
import { readEnvironmentScope } from "../state/session";

type ToastId = ReturnType<typeof toastManager.add>;
interface Notice {
  readonly environmentId: EnvironmentId;
  readonly keys: ReadonlyArray<string>;
  readonly status: NotSharedReason;
  readonly share: SharedSave | null;
}
/** The open notices. A newer save of a setting ends the offer of its old value. */
const notices = new Map<ToastId, Notice>();

function toastOf({ environmentId, keys, status, share }: Notice, m: M) {
  const notice = notSharedNotice(keys, status, m);
  if (notice === null) return null;
  const { title, description, tryAgain } = notice;
  return {
    type: "warning" as const,
    title,
    description,
    ...(tryAgain === null || share === null
      ? {}
      : {
          timeout: 0,
          actionProps: {
            children: tryAgain,
            onClick: () => void saveForAll(environmentId, { retry: share }),
          },
        }),
  };
}

async function notify(next: Notice) {
  const m = await getMessages();
  for (const [id, notice] of notices) {
    const keys = notice.keys.filter((key) => !next.keys.includes(key));
    if (keys.length === notice.keys.length) continue;
    const rest = { ...notice, keys, share: notice.share && withoutKeys(notice.share, next.keys) };
    const toast = toastOf(rest, m);
    if (keys.length === 0 || toast === null) {
      notices.delete(id);
      toastManager.close(id);
    } else {
      notices.set(id, rest);
      toastManager.update(id, toast);
    }
  }
  const toast = toastOf(next, m);
  if (toast === null) return;
  const id: ToastId = toastManager.add({ ...toast, onClose: () => void notices.delete(id) });
  notices.set(id, next);
}

/** Says that no connected machine could publish these settings. */
export const notifyNobody = (environmentId: EnvironmentId, keys: ReadonlyArray<string>) =>
  void notify({ environmentId, keys, status: "nobody", share: null });

export const canSaveForAll = (environmentId: EnvironmentId) =>
  readEnvironment(environmentId)?.serverConfig?.environment.capabilities.saveForAll === true &&
  readEnvironmentScope(environmentId, AuthSettingsWriteScope);

/**
 * Fork, MM-411: one save that `environmentId` also publishes to kitshn. `lost` is what the user
 * can send again when the request fails on its way.
 */
export function saveForAll(
  environmentId: EnvironmentId,
  input: SaveForAllInput,
  options?: AtomCommandOptions,
  lost: SharedSave | undefined = input.retry,
) {
  const target = { environmentId, input };
  const save = runAtomCommand(appAtomRegistry, saveForAllMachines, target, {
    reportFailure: false,
    ...options,
  });
  void save.then((result) => {
    if (result._tag !== "Success" && lost === undefined) return;
    const { status, share } =
      result._tag === "Success" ? result.value : { status: "failed" as const, share: lost! };
    void notify({ environmentId, keys: sharedKeys(share), status, share });
  });
  return save;
}

const SHARE_PAUSE_MS = 1_000;
const pause = createSharePause<EnvironmentId>(
  (environmentId, share) =>
    // oxlint-disable-next-line t3code/no-rpc-permission-bypass -- the client settings, not an RPC client.
    void saveForAll(environmentId, { client: share.values.client }, undefined, share),
  (flush) => setTimeout(flush, SHARE_PAUSE_MS),
);
globalThis.addEventListener?.("pagehide", pause.flush);

/** Shares settings that this app stored for all machines, with the last value of each setting. */
export const shareAppSettings = (environmentId: EnvironmentId, values: SettingValues) =>
  // oxlint-disable-next-line t3code/no-rpc-permission-bypass -- the client settings, not an RPC client.
  pause.add(environmentId, values, readMachineMapState(environmentId)?.settings.client ?? {});

/** `serverEnvironment.updateSettings` for all machines. */
export async function updateSettingsForAll(
  request: {
    readonly environmentId: EnvironmentId;
    readonly input: { readonly patch: ServerSettingsPatch };
  },
  options?: AtomCommandOptions,
) {
  const { environmentId, input } = request;
  // The usual save checks SSH hosts, and they belong to one machine.
  if (canSaveForAll(environmentId) && input.patch.deviceHosts === undefined) {
    const result = await saveForAll(environmentId, { patch: input.patch }, options);
    return result._tag === "Success"
      ? AsyncResult.success(result.value.settings!)
      : AsyncResult.failure(result.cause);
  }
  const { updateSettings } = serverEnvironment;
  const result = await runAtomCommand(appAtomRegistry, updateSettings, request, options);
  if (result._tag === "Success" && readMachineMapState(environmentId)?.joined === true) {
    notifyNobody(environmentId, shareableKeys("server", input.patch));
  }
  return result;
}

/** The settings of `patch` that do not belong to one machine. */
export const shareableKeys = (scope: SettingScope, patch: object) =>
  Object.keys(patch).filter((key) => !isMachineLocalSetting(scope, key));
