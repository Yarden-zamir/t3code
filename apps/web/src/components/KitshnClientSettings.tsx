import { sharedSettingsToApply } from "@t3tools/client-runtime/fork/sharedClientSettings";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { stableStringify } from "@t3tools/shared/relaySigning";
import { useEffect, useEffectEvent } from "react";

import {
  ensureClientSettingsHydrated,
  getClientSettings,
  persistClientSettingsPatch,
} from "../hooks/useSettings";
import {
  readAppliedClientSettings,
  writeAppliedClientSettings,
} from "../machineMap/appliedClientSettings";
import {
  clientSettingsPatchFromDesired,
  withoutDesktopOnlyClientSettings,
} from "../machineMap/clientSettings.logic";
import { isElectron } from "../env";
import { usePrimaryEnvironmentId } from "../state/environments";
import { useMachineMapState } from "../state/machineMap";

/**
 * Fork: the app takes the client settings of `t3.settings` from the machine that serves it. A
 * browser leaves out the settings that only the desktop app uses (MM-416).
 */
export function KitshnClientSettings() {
  const environmentId = usePrimaryEnvironmentId();
  return environmentId === null ? null : <BrowserSettingsSync environmentId={environmentId} />;
}

function BrowserSettingsSync({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const { state } = useMachineMapState(environmentId);
  // oxlint-disable-next-line t3code/no-rpc-permission-bypass -- the client settings scope, not an RPC client.
  const desiredClient = state?.joined === true ? state.settings.client : null;
  const desiredKey = stableStringify(desiredClient);

  const apply = useEffectEvent(async () => {
    if (desiredClient === null) return;
    const { changed, applied } = sharedSettingsToApply(
      isElectron ? desiredClient : withoutDesktopOnlyClientSettings(desiredClient),
      readAppliedClientSettings(),
    );
    if (Object.keys(changed).length > 0) {
      // Before hydration the snapshot holds the defaults, not the saved settings.
      await ensureClientSettingsHydrated();
      const { patch, skipped } = clientSettingsPatchFromDesired(changed, getClientSettings());
      if (skipped.length > 0) {
        console.warn("kitshn: skipped client settings that do not apply here.", skipped);
      }
      if (Object.keys(patch).length > 0) await persistClientSettingsPatch(patch);
    }
    writeAppliedClientSettings(applied);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- applies pushed kitshn values to storage, outside React.
  useEffect(() => {
    void apply();
    // The key stands for the desired values, which arrive as a new object on each push.
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- The key is the trigger.
  }, [desiredKey]);

  return null;
}
