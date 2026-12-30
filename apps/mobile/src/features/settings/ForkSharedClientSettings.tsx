import { useAtomMount, useAtomValue } from "@effect/atom-react";
import { sharedSettingsToApply } from "@t3tools/client-runtime/fork/sharedClientSettings";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { SettingValues } from "@t3tools/contracts/machineMap";
import { stableStringify } from "@t3tools/shared/relaySigning";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { useEffect } from "react";

import { mobilePreferencesFromSharedClientSettings } from "../../lib/forkSharedClientSettings";
import { useEnvironments } from "../../state/environments";
import { machineMapState } from "../../state/forkMachineMap";
import { forAll } from "../../state/forkSaveForAll";
import { mobilePreferencesAtom } from "../../state/preferences";
import { saveMobilePreferencesInBackground } from "../../state/forkSavePreferences";

/**
 * The client values of `t3.settings` from the first environment on kitshn. kitshn gives every
 * machine the same shared part, so the first one decides, like the published themes.
 */
const firstSharedClientSettings = Atom.family((joinedIds: string) =>
  Atom.make((get): SettingValues | null => {
    for (const environmentId of joinedIds.split("\u0000")) {
      if (environmentId === "") continue;
      const result = get(
        machineMapState({ environmentId: EnvironmentId.make(environmentId), input: {} }),
      );
      const state = Option.getOrNull(AsyncResult.value(result));
      // oxlint-disable-next-line t3code/no-rpc-permission-bypass -- the client settings scope, not an RPC client.
      if (state?.joined === true) return state.settings.client;
    }
    return null;
  }).pipe(Atom.withLabel("mobile:fork:shared-client-settings")),
);

/**
 * Fork, MM-416: the app takes the shared client settings that it has as preferences, from the
 * kitshn state that its connections already stream.
 */
export function ForkSharedClientSettings() {
  const { environments } = useEnvironments();
  useAtomMount(forAll.kitshnMachinesAtom);
  const desired = useAtomValue(
    firstSharedClientSettings(
      environments.map(({ environmentId }) => environmentId).join("\u0000"),
    ),
  );
  const preferences = useAtomValue(mobilePreferencesAtom);

  const applied = AsyncResult.isSuccess(preferences)
    ? (preferences.value.machineMapAppliedClientSettings ?? {})
    : null;
  const plan =
    desired === null || applied === null ? null : sharedSettingsToApply(desired, applied);
  const planKey = plan === null ? null : stableStringify(plan.applied);
  const appliedKey = applied === null ? null : stableStringify(applied);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- writes pushed map values to storage, outside React.
  useEffect(() => {
    if (plan === null || planKey === appliedKey) return;
    saveMobilePreferencesInBackground({
      ...mobilePreferencesFromSharedClientSettings(plan.changed),
      machineMapAppliedClientSettings: plan.applied,
    });
    // The keys stand for the plan, which is a new object on each render.
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- The keys are the trigger.
  }, [planKey, appliedKey]);

  return null;
}
