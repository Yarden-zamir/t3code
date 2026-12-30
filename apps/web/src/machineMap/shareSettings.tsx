/**
 * Fork: kitshn's shared `t3.settings` in T3 Settings (MM-411, MM-412).
 * A change saved for all environments becomes the shared value of the map, so offline and new
 * machines get it too. A row shows a marker when the map syncs its value.
 */
import { savedSettingValues, settingsShare } from "@t3tools/client-runtime/fork/shareSettings";
import type { AtomCommandResult } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { KEYBINDINGS_SETTING_KEY } from "@t3tools/contracts/machineMap";
import type { ServerUpsertKeybindingResult } from "@t3tools/contracts/server";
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
import { shareSavedSettings } from "./shareSavedSettings";

/** MM-411: runs after a scoped save, with its first plan and the environments that saved it. */
export type OnScopedSettingsSaved = (
  plan: ReturnType<typeof planScopedSettingsPatch>,
  saved: readonly { readonly environmentId: EnvironmentId }[],
  /** What each environment answered to its save. */
  answers: ReadonlyMap<EnvironmentId, ServerSettings>,
) => void;

/** MM-411: call after a save for all environments, with the environments that saved it. */
export function useShareToMachineMap() {
  const preferred = usePrimaryEnvironmentId();
  const onSaved: OnScopedSettingsSaved = (plan, saved, answers) => {
    const keys = [...new Set(plan.serverWrites.flatMap(({ patch }) => Object.keys(patch)))];
    const values = new Map(
      saved.flatMap(({ environmentId }) => {
        const answer = answers.get(environmentId);
        return answer === undefined
          ? []
          : [[environmentId, savedSettingValues(answer, keys)] as const];
      }),
    );
    const client = plan.hasClientWrite ? plan.clientPatch : {};
    const share = settingsShare({ saved: values, preferred, client });
    if (share !== null) shareSavedSettings(share);
  };
  return onSaved;
}

/**
 * MM-414: call after a keybinding save or remove with the answer of each environment. With "All
 * environments" selected, the rules of the primary environment become the shared `keybindings`.
 */
export function useShareKeybindingsToMachineMap() {
  const { scope, environment, targets } = useSettingsScope();
  const environmentId = scope.kind === "all" ? (environment?.environmentId ?? null) : null;
  const { state } = useMachineMapState(environmentId);
  return (
    saves: readonly { readonly environmentId: EnvironmentId }[],
    answers: readonly AtomCommandResult<ServerUpsertKeybindingResult, unknown>[],
  ) => {
    if (environmentId === null || state === null || !state.joined) return;
    const syncOn = targets.find((target) => target.environmentId === environmentId)?.settings
      .keybindingSync;
    // The server reports no `keybindings` with the sync off, so the share would send nothing.
    if (syncOn !== true) {
      toastManager.add({
        type: "info",
        title: "Keybindings not shared",
        description: "Turn on Sync keybindings to share them through kitshn.",
      });
      return;
    }
    const saved = new Map(
      saves.flatMap(({ environmentId: id }, index) => {
        const answer = answers[index];
        return answer?._tag === "Success" && answer.value.rules !== undefined
          ? [[id, { [KEYBINDINGS_SETTING_KEY]: answer.value.rules }] as const]
          : [];
      }),
    );
    const share = saved.has(environmentId)
      ? settingsShare({ saved, preferred: environmentId })
      : null;
    if (share !== null) shareSavedSettings(share);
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
