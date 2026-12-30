import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { createSaveForAll, notSharedText } from "@t3tools/client-runtime/fork/saveForAll";
import {
  type AtomCommandOptions,
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ServerSettingsPatch } from "@t3tools/contracts/settings";
import { getMessages, msg } from "gt-react";

import { toastManager } from "../components/ui/toast";
import { connectionAtomRuntime } from "../connection/runtime";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { machineMapState } from "../state/machineMap";
import { environmentPresentations } from "../state/presentation";
import { serverEnvironment } from "../state/server";
import { readEnvironmentScope } from "../state/session";

const SHARE_PAUSE_MS = 1_000;
/** The open notice of each setting. */
const notices = new Map<string, ReturnType<typeof toastManager.add>>();

/** Fork, MM-411: see `createSaveForAll`. */
export const forAll = createSaveForAll({
  runtime: connectionAtomRuntime,
  registry: appAtomRegistry,
  presentationsAtom: environmentPresentations.presentationsAtom,
  machineMapState,
  updateSettings: serverEnvironment.updateSettings,
  canWrite: (environmentId) => readEnvironmentScope(environmentId, AuthSettingsWriteScope),
  later: (share) => setTimeout(share, SHARE_PAUSE_MS),
  show: async (key, isShared) => {
    const m = await getMessages();
    const open = notices.get(key);
    if (open !== undefined) toastManager.close(open);
    notices.delete(key);
    if (isShared) return;
    notices.set(key, toastManager.add({ type: "warning", timeout: 0, ...notSharedText(key, m) }));
  },
});
globalThis.addEventListener?.("pagehide", forAll.shareNow);

/** The usual save on one machine, which also shares the values when it can. */
export async function updateSettingsForAll(
  request: {
    readonly environmentId: EnvironmentId;
    readonly input: { readonly patch: ServerSettingsPatch };
  },
  options?: AtomCommandOptions,
) {
  const publisher = forAll.publisherOf([request.environmentId]);
  const result = await forAll.saveSettings(publisher, request, options);
  const saved = result._tag === "Success" ? [request.environmentId] : [];
  forAll.settle(publisher, saved, request.input.patch);
  return result;
}

/** The same for a control that keeps no draft: a failed save shows as an error. */
export async function saveSettingsForAll(environmentId: EnvironmentId, patch: ServerSettingsPatch) {
  const request = { environmentId, input: { patch } };
  const result = await updateSettingsForAll(request, { reportFailure: false });
  if (result._tag === "Success" || isAtomCommandInterrupted(result)) return;
  const m = await getMessages();
  const error = squashAtomCommandFailure(result);
  toastManager.add({
    type: "error",
    title: m(msg("Setting not saved")),
    description:
      (error instanceof Error ? thrownErrorMessage(error, m) : null) ??
      m(msg("The save failed. Try reconnecting and saving again.")),
  });
}
