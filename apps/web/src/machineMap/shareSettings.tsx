/**
 * Fork: kitshn's shared `t3.settings` in T3 Settings (MM-411, MM-412).
 * A change saved for all environments becomes the shared value of the map, so offline and new
 * machines get it too. A row shows a marker when the map syncs its value.
 */
import type { AtomCommandResult } from "@t3tools/client-runtime/state/runtime";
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
import { appAtomRegistry } from "../rpc/atomRegistry";
import { useMachineMapState } from "../state/machineMap";
import { serverEnvironment } from "../state/server";
import { useAtomCommand } from "../state/use-atom-command";
import { forAll, type updateSettingsForAll } from "./saveForAll";

type SettingsScope = ReturnType<typeof useSettingsScope>;
/** `environment` is the primary one, or the first when the primary is not connected. */
const connectedIds = ({ environment, connectedEnvironments }: SettingsScope) =>
  [...(environment === null ? [] : [environment]), ...connectedEnvironments].map(
    ({ environmentId }) => environmentId,
  );

/** MM-411: how a save with "All environments" uses the machine that publishes. */
export function saveForAllScope(scope: SettingsScope) {
  const publisher = forAll.publisherOf(connectedIds(scope));
  return {
    persist: (request: Parameters<typeof updateSettingsForAll>[0]) =>
      forAll.saveSettings(publisher, request, { reportFailure: false }),
    onSaved: (
      { hasClientWrite, clientPatch, serverWrites }: ReturnType<typeof planScopedSettingsPatch>,
      saved: readonly { readonly environmentId: EnvironmentId }[],
    ) => {
      if (hasClientWrite) forAll.shareLater(publisher, clientPatch);
      const ids = saved.map(({ environmentId }) => environmentId);
      forAll.settle(publisher, ids, Object.assign({}, ...serverWrites.map(({ patch }) => patch)));
    },
  };
}

/** MM-414: a keybinding save, which one machine also publishes with all selected. */
export function useKeybindingSave<K extends "upsertKeybinding" | "removeKeybinding">(kind: K) {
  const scope = useSettingsScope();
  const save = useAtomCommand(serverEnvironment[kind], { reportFailure: false });
  return (request: {
    readonly environmentId: EnvironmentId;
    readonly input: NonNullable<SaveForAllInput[K]>;
  }): Promise<AtomCommandResult<unknown, unknown>> => {
    const { environmentId, input } = request;
    const ids = scope.scope.kind === "all" ? connectedIds(scope) : [];
    const publisher = forAll.publisherOf(ids);
    if (environmentId === publisher) {
      const target = scope.targets.find((candidate) => candidate.environmentId === publisher);
      if (target?.settings.keybindingSync === true) {
        return forAll.save(publisher, { [kind]: input }, { reportFailure: false });
      }
      if (appAtomRegistry.get(forAll.machinesAtom).get(publisher)?.isOnKitshn === true) {
        toastManager.add({
          type: "info",
          title: "Keybindings not shared",
          description: "Turn on Sync keybindings to share them through kitshn.",
        });
      }
    } else if (publisher === null && environmentId === ids[0]) {
      forAll.notShared("server", { keybindings: true }, null);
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
