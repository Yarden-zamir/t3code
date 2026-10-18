import type { ThemeAppearance, ThemeColors } from "@t3tools/shared/themePalettes";

/**
 * Fork: the mobile theme id of a theme that a server publishes. The prefix keeps it apart from
 * the built-in ids in stored preferences.
 */
export type PublishedMobileThemeId = `published:${string}`;

const PREFIX = "published:";

export function publishedMobileThemeId(environmentThemeId: string): PublishedMobileThemeId {
  return `${PREFIX}${environmentThemeId}`;
}

export function isPublishedMobileThemeId(value: unknown): value is PublishedMobileThemeId {
  return typeof value === "string" && value.startsWith(PREFIX) && value.length > PREFIX.length;
}

type PublishedPalettes = ReadonlyMap<
  PublishedMobileThemeId,
  Readonly<Partial<Record<ThemeAppearance, ThemeColors>>>
>;

let publishedPalettes: PublishedPalettes = new Map();

/**
 * Fork: the palettes of the published themes, for the palette lookups by theme id in
 * `mobileTheme.ts`. Like web `setEnvironmentThemes`, one module store keeps those lookups pure
 * functions of the id. `AppearancePreferencesProvider` sets it before it resolves a theme.
 *
 * Known limit: a view that memoizes on the theme id, such as the terminal, keeps the old colors
 * when a server republishes a theme under the same id, until the id or the appearance changes.
 */
export function setPublishedMobileThemePalettes(palettes: PublishedPalettes): void {
  publishedPalettes = palettes;
}

export function publishedMobileThemePalette(
  themeId: PublishedMobileThemeId,
  appearance: ThemeAppearance,
): ThemeColors | null {
  return publishedPalettes.get(themeId)?.[appearance] ?? null;
}
