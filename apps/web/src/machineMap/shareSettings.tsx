/**
 * Fork: kitshn's shared `t3.settings` in T3 Settings (MM-411, MM-412).
 * A change saved for all environments becomes the shared value of the map, so offline and new
 * machines get it too. A row shows a marker when the map syncs its value.
 */
import { savedSettingsToShare } from "@t3tools/client-runtime/fork/sharedClientSettings";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { KEYBINDINGS_SETTING_KEY } from "@t3tools/contracts/machineMap";
import type { ServerSettings } from "@t3tools/contracts/settings";
import { part, plural, T, useGT } from "gt-react";
import { CloudOffIcon, RefreshCwIcon } from "lucide-react";

import type { planScopedSettingsPatch } from "../components/settings/scopedSettings";
import {
  useOptionalSettingsScope,
  useSettingsScope,
} from "../components/settings/SettingsScopeContext";
import { toastManager } from "../components/ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../components/ui/tooltip";
import { cn } from "../lib/utils";
import { usePrimaryEnvironmentId } from "../state/environments";
import { useMachineMapState } from "../state/machineMap";
import { shareSavedSettings } from "./shareSavedSettings";

/** The settings that each environment answered to a save. */
type SavedSettings = ReadonlyMap<EnvironmentId, ServerSettings>;
/** MM-411: runs after a scoped save, with its first plan and the environments that saved it. */
export type OnScopedSettingsSaved = (
  plan: ReturnType<typeof planScopedSettingsPatch>,
  saved: readonly { readonly environmentId: EnvironmentId }[],
  settings: SavedSettings,
) => void;

/** MM-411: call after a save for all environments, with the environments that saved it. */
export function useShareToMachineMap() {
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const onSaved: OnScopedSettingsSaved = (plan, saved, settings) => {
    // One environment shares. Another one can hold a different full value for a partial patch.
    const environmentId =
      saved.find((target) => target.environmentId === primaryEnvironmentId)?.environmentId ??
      saved[0]?.environmentId ??
      primaryEnvironmentId;
    if (environmentId === null) return;
    const write = plan.serverWrites.find((target) => target.environmentId === environmentId);
    void shareSavedSettings(
      environmentId,
      savedSettingsToShare(
        settings.get(environmentId),
        Object.keys(write?.patch ?? {}),
        plan.hasClientWrite ? plan.clientPatch : {},
      ),
    );
  };
  return onSaved;
}

/**
 * MM-411 for a value that a feature saves outside T3 Settings, such as the sidebar groups: call
 * after the save on `environmentId` succeeds with its answer, so the saved value becomes the shared
 * value.
 */
export function shareServerSettings(
  environmentId: EnvironmentId,
  keys: readonly (keyof ServerSettings)[],
  saved: ServerSettings,
): void {
  void shareSavedSettings(environmentId, savedSettingsToShare(saved, keys));
}

/**
 * MM-414: call after a keybinding save or remove succeeds. With "All environments" selected, the
 * file of the primary environment becomes the shared `keybindings` value.
 */
export function useShareKeybindingsToMachineMap() {
  const { scope, environment, targets } = useSettingsScope();
  const environmentId = scope.kind === "all" ? (environment?.environmentId ?? null) : null;
  const { state } = useMachineMapState(environmentId);
  return () => {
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
    // The rules are a file of the server, so the server reads them.
    void shareSavedSettings(environmentId, { server: [KEYBINDINGS_SETTING_KEY], client: {} });
  };
}

/** MM-412: a small marker beside a settings row whose value the machine map syncs. */
export function MachineMapSyncedMarker({ keys }: { keys: readonly (keyof ServerSettings)[] }) {
  const gt = useGT();
  const context = useOptionalSettingsScope();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const environmentId =
    context?.scope.kind === "environment" ? context.scope.environmentId : primaryEnvironmentId;
  const { state } = useMachineMapState(keys.length === 0 ? null : environmentId);
  if (state === null || !state.joined) return null;
  const waits = keys.some((key) => state.unshared?.server.includes(key));
  if (!waits && !keys.some((key) => Object.hasOwn(state.settings.server, key))) return null;
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <span
            tabIndex={0}
            aria-label={waits ? gt`Not shared yet` : "Synced through kitshn"}
            className={cn(
              "inline-flex",
              waits ? "text-warning-foreground" : "text-muted-foreground",
            )}
          />
        }
      >
        {waits ? <CloudOffIcon className="size-3" /> : <RefreshCwIcon className="size-3" />}
      </TooltipTrigger>
      <TooltipPopup side="top">
        {waits ? (
          <T>Not shared with your other machines yet. T3 Code tries again by itself.</T>
        ) : (
          "Synced through kitshn. A change for all environments updates the shared value."
        )}
      </TooltipPopup>
    </Tooltip>
  );
}

/**
 * Beside the environment choice of Settings: the settings saved for all environments that kitshn
 * did not take yet. It stays until the server shared them, so no try needs its own notice.
 */
export function UnsharedSettingsNote() {
  const context = useOptionalSettingsScope();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const { state } = useMachineMapState(
    context?.scope.kind === "environment" ? context.scope.environmentId : primaryEnvironmentId,
  );
  const gt = useGT();
  const unshared = state?.joined === true ? state.unshared : undefined;
  if (unshared === undefined) return null;
  // oxlint-disable-next-line t3code/no-rpc-permission-bypass -- the client settings scope, not an RPC client.
  const count = unshared.server.length + unshared.client.length;
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <span
            tabIndex={0}
            role="status"
            className="-mt-6 inline-flex items-center gap-1 self-start px-3 text-xs text-warning-foreground first:mt-0 sm:px-4"
          />
        }
      >
        <CloudOffIcon aria-hidden className="size-3 shrink-0" />
        {gt`${plural(
          { count },
          {
            one: part`${{ count }} setting not shared yet`,
            other: part`${{ count }} settings not shared yet`,
          },
        )}`}
      </TooltipTrigger>
      <TooltipPopup side="bottom">
        {gt`Your other machines do not have these changes, because kitshn did not take them. T3 Code tries again by itself. A value that another machine shares first replaces yours.`}
      </TooltipPopup>
    </Tooltip>
  );
}
