/** Fork: the Up next part of the preferences file, with the names of the desktop settings. */
import * as Schema from "effect/Schema";

export const UpNextPreferences = {
  upNextEnabled: Schema.Boolean,
  upNextIgnoresRead: Schema.Boolean,
  upNextPinnedFirst: Schema.Boolean,
  upNextQuietShelfExpanded: Schema.Boolean,
  upNextWaitingShelfExpanded: Schema.Boolean,
  /** The shared values that this phone applied last; see `sharedSettingsToApply`. */
  upNextAppliedSharedSettings: Schema.Record(Schema.String, Schema.String),
};
const Stored = Schema.Struct(UpNextPreferences);

export const DEFAULT_UP_NEXT_PREFERENCES: typeof Stored.Type = {
  upNextEnabled: false,
  upNextIgnoresRead: true,
  upNextPinnedFirst: true,
  upNextQuietShelfExpanded: true,
  upNextWaitingShelfExpanded: false,
  upNextAppliedSharedSettings: {},
};

const isStored = Schema.is(Stored);

/** Keeps each valid field and defaults the rest, like `decodePreferences`. */
export function decodeUpNextPreferences(record: Readonly<Record<string, unknown>>) {
  let result = DEFAULT_UP_NEXT_PREFERENCES;
  for (const key of Object.keys(UpNextPreferences)) {
    const next: unknown = { ...result, [key]: record[key] };
    if (isStored(next)) result = next;
  }
  return result;
}

const SHARED_KEYS = ["upNextEnabled", "upNextIgnoresRead", "upNextPinnedFirst"] as const;

/** The shared client settings of kitshn that this phone takes. */
export function sharedUpNextSettings(client: Readonly<Record<string, unknown>>) {
  const shared: Partial<Record<(typeof SHARED_KEYS)[number], boolean>> = {};
  for (const key of SHARED_KEYS) {
    const value = client[key];
    if (typeof value === "boolean") shared[key] = value;
  }
  return shared;
}
