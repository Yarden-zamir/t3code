import {
  createSettingsSharer,
  savedSettingValues,
  settingsShare,
} from "@t3tools/client-runtime/fork/shareSettings";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ServerSettings } from "@t3tools/contracts/settings";
import { makeSavedForAllMachines } from "@t3tools/shared/savedForAllMachines";
import { getMessages, msg } from "gt-react";

import { toastManager } from "../components/ui/toast";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { shareMachineMapSettings } from "../state/machineMap";

const ANSWER_WITHIN_MS = 15_000;
const SHARE_PAUSE_MS = 1_000;

/** The client settings that this app saved for all machines (`KitshnClientSettings`). */
export const savedClientSettings = makeSavedForAllMachines();

/** Fork, MM-411: shares the values of a save with all machines. */
export const shareSavedSettings = createSettingsSharer({
  send: async (environmentId, input) => {
    const result = await runAtomCommand(
      appAtomRegistry,
      shareMachineMapSettings,
      { environmentId, input },
      { reportFailure: false, signal: AbortSignal.timeout(ANSWER_WITHIN_MS) },
    );
    return result._tag === "Success" ? result.value : null;
  },
  onSend: ({ client }) => savedClientSettings.note(client),
  showFailure: (names, tryAgain) => {
    let id: ReturnType<typeof toastManager.add> | null = null;
    let isClosed = false;
    void getMessages().then((m) => {
      if (isClosed) return;
      id = toastManager.add({
        type: "warning",
        title: m(msg`Not shared: ${{ settings: names }}`),
        description: m(msg("It is saved, but your other machines do not have it yet.")),
        timeout: 0,
        actionProps: { children: m(msg("Try again")), onClick: tryAgain },
      });
    });
    return () => {
      isClosed = true;
      if (id !== null) toastManager.close(id);
    };
  },
  pause: () => new Promise((resolve) => setTimeout(resolve, SHARE_PAUSE_MS)),
});

/** The same for one environment and `keys` of its answer to the save. */
export function shareServerSettings(
  environmentId: EnvironmentId,
  keys: readonly (keyof ServerSettings)[],
  saved: ServerSettings,
): void {
  const values = new Map([[environmentId, savedSettingValues(saved, keys)]]);
  const share = settingsShare({ saved: values, preferred: environmentId });
  if (share !== null) shareSavedSettings(share);
}
