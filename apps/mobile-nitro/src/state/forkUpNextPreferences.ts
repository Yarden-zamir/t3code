/** Fork: the thread list part of the preferences file, with the names of the desktop settings. */
import { DEFAULT_SIDEBAR_TAB_ID } from "@t3tools/client-runtime/state/sidebarTabs";
import { UpNextTabs } from "@t3tools/contracts/forkUpNext";
import * as Schema from "effect/Schema";

export const UpNextPreferences = {
  upNextEnabled: Schema.Boolean,
  upNextIgnoresRead: Schema.Boolean,
  upNextPinnedFirst: Schema.Boolean,
  upNextTabs: UpNextTabs,
  upNextQuietShelfExpanded: Schema.Boolean,
  upNextWaitingShelfExpanded: Schema.Boolean,
  /** The shared values that this phone applied last; see `sharedSettingsToApply`. */
  upNextAppliedSharedSettings: Schema.Record(Schema.String, Schema.String),
  /** The open sidebar tab, for the next start of the app. */
  sidebarTabId: Schema.String,
};
const Stored = Schema.Struct(UpNextPreferences);

export const DEFAULT_UP_NEXT_PREFERENCES: typeof Stored.Type = {
  upNextEnabled: false,
  upNextIgnoresRead: true,
  upNextPinnedFirst: true,
  upNextTabs: "first",
  upNextQuietShelfExpanded: true,
  upNextWaitingShelfExpanded: false,
  upNextAppliedSharedSettings: {},
  sidebarTabId: DEFAULT_SIDEBAR_TAB_ID,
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

const SHARED_KEYS = [
  "upNextEnabled",
  "upNextIgnoresRead",
  "upNextPinnedFirst",
  "upNextTabs",
] as const;
type Shared = Partial<Pick<typeof Stored.Type, (typeof SHARED_KEYS)[number]>>;

/** The shared client settings of kitshn that this phone takes. */
export function sharedUpNextSettings(client: Readonly<Record<string, unknown>>): Shared {
  const shared: Shared = {};
  for (const key of SHARED_KEYS) {
    const next = { ...DEFAULT_UP_NEXT_PREFERENCES, [key]: client[key] };
    if (isStored(next)) Object.assign(shared, { [key]: next[key] });
  }
  return shared;
}
