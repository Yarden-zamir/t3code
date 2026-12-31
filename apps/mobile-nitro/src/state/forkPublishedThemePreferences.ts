/** Fork: the published themes in the preferences file, beside the themes and the choice of the owner. */
import type { PublishedThemeRecord } from "@t3tools/client-runtime/fork/publishedThemes";
import { isMobileThemeId, readSavedMobileThemes } from "@t3tools/shared/mobileTheme";
import type { ThemeDefinition } from "@t3tools/shared/themePalettes";
import * as Schema from "effect/Schema";

const FollowedTheme = Schema.Struct({
  server: Schema.String,
  themeId: Schema.declare(isMobileThemeId),
  setAt: Schema.String,
});
const ChosenAt = Schema.Struct({
  light: Schema.optionalKey(Schema.String),
  dark: Schema.optionalKey(Schema.String),
});

export const PublishedThemePreferences = {
  publishedThemes: Schema.Array(
    Schema.declare(
      (value): value is ThemeDefinition => typeof value === "object" && value !== null,
    ),
  ),
  followedTheme: Schema.NullOr(FollowedTheme),
  ownThemeChosenAt: ChosenAt,
};

export const DEFAULT_PUBLISHED_THEME_PREFERENCES: PublishedThemeRecord = {
  publishedThemes: [],
  followedTheme: null,
  ownThemeChosenAt: {},
};

const isFollowedTheme = Schema.is(FollowedTheme);
const isChosenAt = Schema.is(ChosenAt);

/** The reader of added themes drops the style, so the font comes back from the saved entry. */
function savedThemes(value: unknown): ReadonlyArray<ThemeDefinition> {
  return readSavedMobileThemes(value).map((theme) => {
    const saved = (value as ReadonlyArray<Partial<ThemeDefinition> | null>).find(
      (entry) => entry?.id === theme.id,
    );
    const sans: unknown = saved?.style?.fonts?.sans;
    return typeof sans === "string" ? { ...theme, style: { fonts: { sans } } } : theme;
  });
}

export function decodePublishedThemePreferences(
  record: Readonly<Record<string, unknown>>,
): PublishedThemeRecord {
  const { publishedThemes, followedTheme, ownThemeChosenAt } = record;
  return {
    publishedThemes: savedThemes(publishedThemes),
    followedTheme: isFollowedTheme(followedTheme) ? followedTheme : null,
    ownThemeChosenAt: isChosenAt(ownThemeChosenAt) ? ownThemeChosenAt : {},
  };
}
