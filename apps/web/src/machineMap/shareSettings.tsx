/**
 * Fork: kitshn's shared `t3.settings` in T3 Settings (MM-411, MM-412).
 * A change saved for all environments becomes the shared value of the map, so offline and new
 * machines get it too. A row shows a marker when the map syncs its value.
 */
import { choosePublisher } from "@t3tools/client-runtime/fork/saveForAll";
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
import { useJoinedEnvironments, useMachineMapState } from "../state/machineMap";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { serverEnvironment } from "../state/server";
import { useAtomCommand } from "../state/use-atom-command";
import {
  canSaveForAll,
  notifyNobody,
  saveForAll,
  shareableKeys,
  shareAppSettings,
  updateSettingsForAll,
} from "./saveForAll";

/** MM-411: the machine that publishes a save with "All environments", and one that is on kitshn. */
function usePublisher() {
  const { scope, environment, connectedEnvironments } = useSettingsScope();
  // `environment` is the primary one, or the first when the primary is not connected.
  const connected =
    scope.kind === "all" && environment !== null
      ? [...new Set([environment, ...connectedEnvironments].map((entry) => entry.environmentId))]
      : [];
  const joined = useJoinedEnvironments(connected);
  const isOnKitshn = (id: EnvironmentId) => joined.includes(id);
  // At the time of a save: the capabilities and permissions change without a render here.
  return () => ({
    publisherId: choosePublisher(connected, canSaveForAll, isOnKitshn),
    joinedId: connected.find(isOnKitshn) ?? null,
  });
}

/** How a save with "All environments" uses the machine that publishes. */
export function useSaveForAll() {
  const findPublisher = usePublisher();
  return {
    persist: (request: Parameters<typeof updateSettingsForAll>[0]) =>
      request.environmentId === findPublisher().publisherId
        ? updateSettingsForAll(request)
        : runAtomCommand(appAtomRegistry, serverEnvironment.updateSettings, request, {
            reportFailure: false,
          }),
    onSaved: (
      plan: ReturnType<typeof planScopedSettingsPatch>,
      saved: readonly { readonly environmentId: EnvironmentId }[],
    ) => {
      const { publisherId, joinedId } = findPublisher();
      if (plan.hasClientWrite && publisherId !== null) {
        shareAppSettings(publisherId, plan.clientPatch);
      }
      const isSaved = saved.length > 0;
      const isPublished = saved.some(({ environmentId }) => environmentId === publisherId);
      const missed = [
        ...(isSaved && !isPublished
          ? plan.serverWrites.flatMap(({ patch }) => shareableKeys("server", patch))
          : []),
        ...(publisherId === null ? shareableKeys("client", plan.clientPatch) : []),
      ];
      if (joinedId !== null && missed.length > 0) notifyNobody(joinedId, [...new Set(missed)]);
    },
  };
}

/** MM-414: a keybinding save, which one machine also publishes with all selected. */
export function useKeybindingSave<K extends "upsertKeybinding" | "removeKeybinding">(kind: K) {
  const { targets } = useSettingsScope();
  const findPublisher = usePublisher();
  const save = useAtomCommand(serverEnvironment[kind], { reportFailure: false });
  return (request: {
    readonly environmentId: EnvironmentId;
    readonly input: NonNullable<SaveForAllInput[K]>;
  }): Promise<AtomCommandResult<unknown, unknown>> => {
    const { environmentId, input } = request;
    const { publisherId, joinedId } = findPublisher();
    if (joinedId !== null && environmentId === (publisherId ?? joinedId)) {
      const target = targets.find((candidate) => candidate.environmentId === environmentId);
      if (target?.settings.keybindingSync !== true) {
        toastManager.add({
          type: "info",
          title: "Keybindings not shared",
          description: "Turn on Sync keybindings to share them through kitshn.",
        });
      } else if (publisherId === null) {
        notifyNobody(joinedId, ["keybindings"]);
      } else {
        return saveForAll(publisherId, { [kind]: input });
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
