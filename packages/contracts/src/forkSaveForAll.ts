/** Fork: a save with "All environments" on the server that also gives it to kitshn (MM-411). */
import * as Schema from "effect/Schema";
import * as Struct from "effect/Struct";

import { AuthSettingsWriteScope, type AuthEnvironmentScope } from "./auth.ts";
import { SettingValues } from "./machineMap.ts";
import { ServerRemoveKeybindingInput, ServerUpsertKeybindingInput } from "./server.ts";
import {
  ClientServerSettingsPatch,
  requiredScopesForServerSettingsPatch,
  ServerSettings,
} from "./settings.ts";

/** One of the fields. The server publishes exactly what this save wrote. */
export const SaveForAllInput = Schema.Struct({
  /** SSH hosts belong to one machine and need the checks of `server.updateSettings`. */
  patch: Schema.optionalKey(ClientServerSettingsPatch.mapFields(Struct.omit(["deviceHosts"]))),
  upsertKeybinding: Schema.optionalKey(ServerUpsertKeybindingInput),
  removeKeybinding: Schema.optionalKey(ServerRemoveKeybindingInput),
  /** Settings that only the app stores. */
  client: Schema.optionalKey(SettingValues),
});
export type SaveForAllInput = typeof SaveForAllInput.Type;

/** The scopes of the usual save of the same settings, and always the one for settings. */
export const requiredScopesForSaveForAll = ({
  patch = {},
  upsertKeybinding: _upsert,
  removeKeybinding: _remove,
  client: _client,
  ...rest
}: SaveForAllInput): ReadonlyArray<AuthEnvironmentScope> => {
  // A new form does not compile before it is above, and an unknown one is refused.
  const unknown: Readonly<Record<string, never>> = rest;
  if (Object.keys(unknown).length > 0) {
    throw new Error(`saveForAll has no scopes for ${Object.keys(unknown).join(", ")}.`);
  }
  return [...new Set([AuthSettingsWriteScope, ...requiredScopesForServerSettingsPatch(patch)])];
};

export const SaveForAllResult = Schema.Struct({
  /** What a `patch` saved. */
  settings: Schema.optionalKey(ServerSettings),
  status: Schema.Literals(["published", "failed", "notOnKitshn"]),
  /** The settings that are for other machines too. */
  keys: Schema.Array(Schema.String),
});
export type SaveForAllResult = typeof SaveForAllResult.Type;
