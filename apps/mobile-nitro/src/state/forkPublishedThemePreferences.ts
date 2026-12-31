/** Fork: the published themes part of the preferences file. The themes are in `customThemes`. */
import type { PublishedThemeRecord } from "@t3tools/client-runtime/fork/publishedThemes";
import * as Schema from "effect/Schema";

export const PublishedThemePreferences = {
  publishedThemeFonts: Schema.Record(Schema.String, Schema.String),
  publishedThemeFollowed: Schema.String,
  publishedThemeReplaced: Schema.Struct({
    light: Schema.optionalKey(Schema.String),
    dark: Schema.optionalKey(Schema.String),
  }),
};
const Stored = Schema.Struct(PublishedThemePreferences);

export const DEFAULT_PUBLISHED_THEME_PREFERENCES: PublishedThemeRecord = {
  publishedThemeFonts: {},
  publishedThemeFollowed: "",
  publishedThemeReplaced: {},
};

const isStored = Schema.is(Stored);

export function decodePublishedThemePreferences(
  record: Readonly<Record<string, unknown>>,
): PublishedThemeRecord {
  const stored = {
    publishedThemeFonts: record.publishedThemeFonts,
    publishedThemeFollowed: record.publishedThemeFollowed,
    publishedThemeReplaced: record.publishedThemeReplaced,
  };
  return isStored(stored) ? stored : DEFAULT_PUBLISHED_THEME_PREFERENCES;
}
