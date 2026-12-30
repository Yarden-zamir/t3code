/**
 * Fork: the checks of `kitshn op t3.set_setting` and `t3.set_shared_setting` (K-709). A value goes
 * into the machine part or the shared part only
 * when this server and its clients would apply it, so a typo or a bad value fails at once instead
 * of a warning at apply time.
 */
import {
  ClientSettingsPatch,
  ServerSettings,
  ServerSettingsPatch,
} from "@t3tools/contracts/settings";
import {
  isAllMachinesSetting,
  isMachineLocalSetting,
  KEYBINDINGS_SETTING_KEY,
  type SettingScope,
} from "@t3tools/contracts/machineMap";
import * as Schema from "effect/Schema";

import { keybindingsProblem } from "../machineMap/keybindingSync.ts";
import { THEME_SETTING_KEYS, themeSettingProblem } from "../machineMap/themeSync.ts";

const decodeServerPatch = Schema.decodeUnknownExit(ServerSettingsPatch);
const isServerPatch = (patch: unknown) => decodeServerPatch(patch)._tag === "Success";
const isClientPatch = Schema.is(ClientSettingsPatch);

interface SettingChange {
  readonly scope: SettingScope;
  readonly key: string;
  /** Undefined clears the key. */
  readonly value?: unknown;
}

/** Why `change` cannot go into the settings part `part`, or null when it can. */
export const settingChangeProblem = (
  change: SettingChange,
  part: Readonly<Record<string, unknown>>,
  forOneMachine = false,
): string | null => {
  const { scope, key, value } = change;
  // A clear needs no known key, so a value of a removed or newly machine-local setting can still go.
  if (value === undefined) {
    return Object.hasOwn(part, key) ? null : `${key} is not set in the ${scope} part.`;
  }
  if (isMachineLocalSetting(scope, key)) {
    return `${key} belongs to one machine and is not set through kitshn.`;
  }
  if (forOneMachine && isAllMachinesSetting(scope, key)) {
    return `${key} has one value for all machines. Set it with t3.set_shared_setting.`;
  }
  if (scope === "client") {
    if (!Object.hasOwn(ClientSettingsPatch.fields, key)) return `${key} is not a client setting.`;
    return isClientPatch({ [key]: value }) ? null : `${key} does not take this value.`;
  }
  if (key === KEYBINDINGS_SETTING_KEY) return keybindingsProblem(value);
  if (THEME_SETTING_KEYS.has(key)) return themeSettingProblem(key, value);
  // The patch also has commands, such as `setMcpServerEager`. They are no settings.
  if (!Object.hasOwn(ServerSettings.fields, key) || !Object.hasOwn(ServerSettingsPatch.fields, key))
    return `${key} is not a server setting.`;
  return isServerPatch({ [key]: value }) ? null : `${key} does not take this value.`;
};
