/** Fork: what `serverSettings.ts` adds to upstream's reads and writes, one line per hook there. */
import { BLOCK_EVERY_BACKGROUND_CONTACT } from "@t3tools/contracts/forkSettings";
import {
  DEFAULT_SERVER_SETTINGS,
  type ServerSettings,
  type ServerSettingsError,
  type ServerSettingsPatch,
} from "@t3tools/contracts/settings";
import {
  applyServerSettingsPatch,
  resolveBackgroundNetworkKindPatch,
} from "@t3tools/shared/serverSettings";
import * as Effect from "effect/Effect";

/** Tests run with background network contact allowed, as upstream; guard tests opt in. */
export const TEST_DEFAULTS: ServerSettings = {
  ...DEFAULT_SERVER_SETTINGS,
  blockBackgroundNetwork: false,
};

/** While settings.json does not decode. History retention deletes output, so it waits too. */
export const UNREADABLE_SETTINGS = {
  ...BLOCK_EVERY_BACKGROUND_CONTACT,
  toolOutputTruncateAfterDays: null,
  toolOutputClearAfterDays: null,
} as const;

/** `patch` on `current`: one background network kind counts against the switch a lock enforces. */
export const applyPatch = (
  current: ServerSettings,
  patch: ServerSettingsPatch,
  applyLocks: (settings: ServerSettings) => ServerSettings,
): ServerSettings =>
  applyServerSettingsPatch(
    current,
    resolveBackgroundNetworkKindPatch(patch, current, applyLocks(current)),
  );

export type UpdateWith = (
  /** As in the file: what a change is made of. */
  stored: ServerSettings,
  /** With the values of secrets and the locks of a policy: what the providers run with. */
  effective: ServerSettings,
) => Effect.Effect<ServerSettings, ServerSettingsError>;

/** `update` with the effective settings of the same moment, for a caller that holds the lock. */
export const withEffective =
  (effective: Effect.Effect<ServerSettings, ServerSettingsError>, update: UpdateWith) =>
  (stored: ServerSettings) =>
    Effect.flatMap(effective, (settings) => update(stored, settings));
