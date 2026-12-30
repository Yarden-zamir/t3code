/** Fork: a save with "All environments" on the server that also gives it to kitshn (MM-411). */
import * as Schema from "effect/Schema";
import * as Struct from "effect/Struct";

import { ScopedSettingValues, SettingValues } from "./machineMap.ts";
import { ServerRemoveKeybindingInput, ServerUpsertKeybindingInput } from "./server.ts";
import { ClientServerSettingsPatch, ServerSettings } from "./settings.ts";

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

export const SaveForAllResult = Schema.Struct({
  /** What a `patch` saved. */
  settings: Schema.optionalKey(ServerSettings),
  /** `refused`: another machine changed the setting since the failed save. */
  status: Schema.Literals(["published", "failed", "refused", "notOnKitshn"]),
  share: SharedSave,
});
export type SaveForAllResult = typeof SaveForAllResult.Type;
