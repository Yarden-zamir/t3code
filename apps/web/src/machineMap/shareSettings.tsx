/**
 * Fork: kitshn's shared `t3.settings` in T3 Settings (MM-411, MM-412).
 * A change saved for all environments becomes the shared value of the map, so offline and new
 * machines get it too. A row shows a marker when the map syncs its value.
 */
import { type AtomCommandResult, runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { SaveForAllInput } from "@t3tools/contracts/forkSaveForAll";
import type { ServerSettings } from "@t3tools/contracts/settings";
import { RefreshCwIcon } from "lucide-react";

import type { planScopedSettingsPatch } from "../components/settings/scopedSettings";
import {
  useOptionalSettingsScope,
  useSettingsScope,
} from "../components/settings/SettingsScopeContext";
import { toastManager } from "../components/ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../components/ui/tooltip";
import { usePrimaryEnvironmentId } from "../state/environments";
import { useMachineMapState } from "../state/machineMap";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { serverEnvironment } from "../state/server";
import { useAtomCommand } from "../state/use-atom-command";
import { saveForAll, shareAppSettings, updateSettingsForAll } from "./saveForAll";

/** MM-411: the server that publishes, and how a save with "All environments" uses it. */
export function useSaveForAll() {
  const { scope, environments } = useSettingsScope();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const publisherId =
    scope.kind === "all" ? (primaryEnvironmentId ?? environments[0]?.environmentId ?? null) : null;
  return {
    persist: (request: Parameters<typeof updateSettingsForAll>[0]) =>
      request.environmentId === publisherId
        ? updateSettingsForAll(request)
        : runAtomCommand(appAtomRegistry, serverEnvironment.updateSettings, request, {
            reportFailure: false,
          }),
    onSaved: ({ hasClientWrite, clientPatch }: ReturnType<typeof planScopedSettingsPatch>) => {
      if (hasClientWrite && publisherId !== null) {
        shareAppSettings(publisherId, clientPatch);
      }
    },
  };
}

/** MM-414: a keybinding save, which the primary environment also publishes with all selected. */
export function useKeybindingSave<K extends "upsertKeybinding" | "removeKeybinding">(kind: K) {
  const { scope, environment, targets } = useSettingsScope();
  const publisherId = scope.kind === "all" ? (environment?.environmentId ?? null) : null;
  const { state } = useMachineMapState(publisherId);
  const save = useAtomCommand(serverEnvironment[kind], { reportFailure: false });
  return (request: {
    readonly environmentId: EnvironmentId;
    readonly input: NonNullable<SaveForAllInput[K]>;
  }): Promise<AtomCommandResult<unknown, unknown>> => {
    const { environmentId, input } = request;
    if (environmentId === publisherId && state?.joined === true) {
      const target = targets.find((candidate) => candidate.environmentId === environmentId);
      if (target?.settings.keybindingSync === true) {
        const saved = saveForAll(environmentId, { [kind]: input });
        if (saved !== null) return saved;
      } else {
        toastManager.add({
          type: "info",
          title: "Keybindings not shared",
          description: "Turn on Sync keybindings to share them through kitshn.",
        });
      }
    }
    return save(request as never);
  };
}

/** MM-412: a small marker beside a settings row whose value the machine map syncs. */
export function MachineMapSyncedMarker({ keys }: { keys: readonly (keyof ServerSettings)[] }) {
  const context = useOptionalSettingsScope();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const environmentId =
    context?.scope.kind === "environment" ? context.scope.environmentId : primaryEnvironmentId;
  const { state } = useMachineMapState(keys.length === 0 ? null : environmentId);
  const synced = state === null || !state.joined ? {} : state.settings.server;
  if (!keys.some((key) => Object.hasOwn(synced, key))) return null;
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <span
            tabIndex={0}
            aria-label="Synced through kitshn"
            className="inline-flex text-muted-foreground"
          />
        }
      >
        <RefreshCwIcon className="size-3" />
      </TooltipTrigger>
      <TooltipPopup side="top">
        Synced through kitshn. A change for all environments updates the shared value.
      </TooltipPopup>
    </Tooltip>
  );
}
