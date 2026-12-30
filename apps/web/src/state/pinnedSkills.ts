import { useAtomValue } from "@effect/atom-react";
import { savedSettingsToShare } from "@t3tools/client-runtime/fork/sharedClientSettings";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";

import { shareSavedSettings } from "../machineMap/shareSavedSettings";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { serverEnvironment } from "./server";
import { useEnvironmentScope } from "./session";

const NO_PINS: ReadonlyArray<string> = [];

/** Fork: the `pinnedSkills` setting. Every client of an environment shows the same pins. */
export function usePinnedSkills(environmentId: EnvironmentId) {
  const settings = useAtomValue(serverEnvironment.settingsValueAtom(environmentId));
  const canPin = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  return { pins: settings?.pinnedSkills ?? NO_PINS, canPin };
}

/** Pins or unpins, then shares the list with the other machines on the kitshn map (MM-411). */
export async function togglePinnedSkill(environmentId: EnvironmentId, name: string) {
  const settings = appAtomRegistry.get(serverEnvironment.settingsValueAtom(environmentId));
  const pins = settings?.pinnedSkills ?? NO_PINS;
  const pinnedSkills = pins.includes(name) ? pins.filter((pin) => pin !== name) : [...pins, name];
  const saved = await runAtomCommand(
    appAtomRegistry,
    serverEnvironment.updateSettings,
    { environmentId, input: { patch: { pinnedSkills } } },
    { label: "pinned skills update" },
  );
  if (saved._tag === "Failure") return;
  await shareSavedSettings(environmentId, savedSettingsToShare(saved.value, ["pinnedSkills"]));
}
