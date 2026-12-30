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
import * as Predicate from "effect/Predicate";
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

/**
 * The shared settings that a save merges field by field, see `applyServerSettingsPatch`. It
 * replaces every other setting whole. A test compares the two.
 */
export const MERGED_SERVER_SETTINGS: ReadonlySet<string> = new Set([
  "agentFeedback",
  "observability",
  "pullRequestWatchRemarkFilter",
  "secretProviders",
  "sourceControlWritingStyle",
  "storageCleanup",
  "threadCardLayouts",
  "usageModelAliases",
  "usagePriceOverrides",
] satisfies ReadonlyArray<keyof ServerSettings>);

type Fields = Readonly<Record<string, unknown>>;

/** The fields that a save merges one by one, or null for a value that is replaced whole. */
const fieldsOf = (key: string, value: unknown): Fields | null => {
  if (!Predicate.isObject(value)) return null;
  if (MERGED_SERVER_SETTINGS.has(key)) return value as Fields;
  const { mode, rules } = value as Fields;
  return key === "worktreeCleanup" && mode === "custom" ? (rules as Fields) : null;
};
const withFields = (key: string, fields: Fields) =>
  key === "worktreeCleanup" ? { mode: "custom", rules: fields } : fields;

/** `value` with only the fields that `like` has. A removed entry is `missing`, or left out. */
export const settingFieldsLike = (key: string, value: unknown, like: unknown, missing?: null) => {
  const fields = fieldsOf(key, value);
  const wanted = fieldsOf(key, like);
  if (fields === null || wanted === null) return value;
  return withFields(
    key,
    Object.fromEntries(
      Object.keys(wanted)
        .filter((name) => missing === null || Object.hasOwn(fields, name))
        .map((name) => [name, Object.hasOwn(fields, name) ? fields[name] : missing]),
    ),
  );
};

/** `value` over the shared value, as a save on a machine merges it. */
export const mergedSetting = (key: string, shared: unknown, value: unknown): unknown => {
  const old = fieldsOf(key, shared);
  const next = fieldsOf(key, value);
  return old === null || next === null ? value : withFields(key, { ...old, ...next });
};
