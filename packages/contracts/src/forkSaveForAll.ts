/** Fork: a save with "All environments" on the server that also gives it to kitshn (MM-411). */
import * as Schema from "effect/Schema";
import * as Struct from "effect/Struct";

import { AuthSettingsWriteScope, type AuthEnvironmentScope } from "./auth.ts";
import { ScopedSettingValues, SettingValues } from "./machineMap.ts";
import { ServerRemoveKeybindingInput, ServerUpsertKeybindingInput } from "./server.ts";
import {
  ClientServerSettingsPatch,
  requiredScopesForServerSettingsPatch,
  ServerSettings,
  type ServerSettingsPatch,
} from "./settings.ts";

/** What a save gave to kitshn, and the shared values of that moment. */
export const SharedSave = Schema.Struct({
  values: ScopedSettingValues,
  replaces: ScopedSettingValues,
});
export type SharedSave = typeof SharedSave.Type;

/** One of the fields. The server publishes exactly what this save wrote. */
export const SaveForAllInput = Schema.Struct({
  /** SSH hosts belong to one machine and need the checks of `server.updateSettings`. */
  patch: Schema.optionalKey(ClientServerSettingsPatch.mapFields(Struct.omit(["deviceHosts"]))),
  upsertKeybinding: Schema.optionalKey(ServerUpsertKeybindingInput),
  removeKeybinding: Schema.optionalKey(ServerRemoveKeybindingInput),
  /** Settings that only the app stores. */
  client: Schema.optionalKey(SettingValues),
  /** "Try again" after `failed`. */
  retry: Schema.optionalKey(SharedSave),
});
export type SaveForAllInput = typeof SaveForAllInput.Type;

/** The settings that each form writes. A new form does not compile without its entry. */
const WRITTEN_SETTINGS: {
  readonly [Form in keyof SaveForAllInput]-?: (
    value: NonNullable<SaveForAllInput[Form]>,
  ) => ServerSettingsPatch;
} = {
  patch: (patch) => patch,
  upsertKeybinding: () => ({}),
  removeKeybinding: () => ({}),
  client: () => ({}),
  retry: ({ values }) => values.server,
};

/** The scopes of the usual save of the same settings, and always the one for settings. */
export const requiredScopesForSaveForAll = (
  input: Readonly<Record<string, unknown>>,
): ReadonlyArray<AuthEnvironmentScope> => {
  const scopes = Object.entries(input).flatMap(([form, value]) => {
    if (!Object.hasOwn(WRITTEN_SETTINGS, form)) {
      throw new Error(`saveForAll form ${form} has no declared authorization scope.`);
    }
    const written = WRITTEN_SETTINGS[form as keyof SaveForAllInput] as (
      value: unknown,
    ) => ServerSettingsPatch;
    return requiredScopesForServerSettingsPatch(written(value));
  });
  return [...new Set([AuthSettingsWriteScope, ...scopes])];
};

export const SaveForAllResult = Schema.Struct({
  /** What a `patch` saved. */
  settings: Schema.optionalKey(ServerSettings),
  /** `refused`: another machine changed the setting since the failed save. */
  status: Schema.Literals(["published", "failed", "refused", "notOnKitshn"]),
  share: SharedSave,
});
export type SaveForAllResult = typeof SaveForAllResult.Type;
