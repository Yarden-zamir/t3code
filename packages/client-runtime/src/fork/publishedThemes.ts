/**
 * Fork: the themes that servers publish, on the phone (`mobilePublishedThemes`). A published theme
 * is kept as one more added theme, so everything that draws an added theme draws it too, also at
 * the next start and without a connection.
 */
import type { EnvironmentTheme } from "@t3tools/contracts/server";
import {
  customMobileThemeId,
  flattenThemeColor,
  isMobileThemeId,
  isDarkThemeColor,
  mobileThemeAppearances,
  resolveMobileThemeIds,
  themeColorContrastRatio,
  themeColorWithContrast,
  type MobileThemeId,
} from "@t3tools/shared/mobileTheme";
import {
  createVividThemeColors,
  getStandardThemeColors,
  themeColorToHex,
  toCanonicalThemeColor,
} from "@t3tools/shared/themeColors";
import {
  RESERVED_THEME_IDS,
  THEME_COLOR_ROLES,
  type ThemeAppearance,
  type ThemeColorRole,
  type ThemeColors,
  type ThemeDefinition,
} from "@t3tools/shared/themePalettes";
import * as Equal from "effect/Equal";

// No theme file can have this id: a file name with a colon is not a theme id.
const PREFIX = "published:";
const APPEARANCES = ["light", "dark"] as const;
const COLOR_ROLES: ReadonlySet<string> = new Set(THEME_COLOR_ROLES);

export function isPublishedTheme(theme: { readonly id: string }): boolean {
  return theme.id.startsWith(PREFIX);
}

const readableOn = (surfaces: ReadonlyArray<ThemeColorRole>, minimum = 4.5) => ({
  surfaces,
  minimum,
});

/** The surfaces that each text color is drawn on. */
const TEXT_SURFACES: Partial<Record<ThemeColorRole, ReturnType<typeof readableOn>>> = {
  text: readableOn(["canvas", "surface", "surfaceRaised", "chrome", "muted"]),
  textMuted: readableOn(["canvas", "surface", "surfaceRaised", "muted"]),
  mutedForeground: readableOn(["canvas", "surface", "surfaceRaised", "muted"]),
  secondaryLabel: readableOn(["canvas", "surface", "muted"]),
  placeholder: readableOn(["canvas", "surface", "muted"]),
  iconMuted: readableOn(["canvas", "surface", "muted"], 3),
  toolbarForeground: readableOn(["toolbar"]),
  toolbarControlForeground: readableOn(["toolbarControl"]),
  accentForeground: readableOn(["accent"]),
  secondaryForeground: readableOn(["secondary"]),
  errorForeground: readableOn(["errorSurface", "canvas", "surface", "muted"]),
  warningForeground: readableOn(["warningSurface", "canvas", "surface", "muted"]),
  updateForeground: readableOn(["updateSurface"]),
  accentSurfaceForeground: readableOn(["accentSurface"]),
  messageForeground: readableOn(["messageSurface"]),
  messageActionForeground: readableOn(["messageAction"]),
  codeForeground: readableOn(["codeBackground"]),
  sidebarForeground: readableOn(["sidebar", "sidebarRowHover", "sidebarRowActive"]),
  sidebarMutedForeground: readableOn(["sidebar", "sidebarRowHover"]),
  terminalForeground: readableOn(["terminalBackground"]),
};

/** `colors` with readable text, or null when no text color can be read on all of its surfaces. */
function withReadableText(colors: ThemeColors): ThemeColors | null {
  const hex = (role: ThemeColorRole) => themeColorToHex(colors[role]) ?? colors[role];
  const canvas = flattenThemeColor(hex("canvas"), "#000000");
  const result: Record<ThemeColorRole, string> = { ...colors };
  for (const [role, rule] of Object.entries(TEXT_SURFACES)) {
    const surfaces = rule.surfaces.map((surface) => flattenThemeColor(hex(surface), canvas));
    const contrast = (color: string) =>
      Math.min(...surfaces.map((surface) => themeColorContrastRatio(color, surface)));
    const color = flattenThemeColor(hex(role as ThemeColorRole), surfaces[0] ?? canvas);
    if (contrast(color) >= rule.minimum) continue;
    const readable = themeColorWithContrast(color, surfaces, rule.minimum);
    // A light and a dark surface under one text color: the nearest color is readable on neither.
    if (contrast(readable) < 3) return null;
    result[role as ThemeColorRole] = toCanonicalThemeColor(readable) ?? readable;
  }
  return result;
}

/** The listed colors that are colors. A theme file can hold any text there. */
function listedColors(colors: Readonly<Record<string, string>> | undefined) {
  const listed: Partial<Record<ThemeColorRole, string>> = {};
  for (const [role, value] of Object.entries(colors ?? {})) {
    const color = toCanonicalThemeColor(value);
    if (color !== null && COLOR_ROLES.has(role)) listed[role as ThemeColorRole] = color;
  }
  return listed;
}

function palette(theme: EnvironmentTheme, base: boolean): ThemeColors | null {
  const { canvas, accent } = theme;
  const listed = listedColors(
    base ? theme.colors : theme.variants?.[theme.appearance === "dark" ? "light" : "dark"],
  );
  const seeded = base && canvas !== undefined && accent !== undefined;
  if (!seeded && Object.keys(listed).length === 0) return null;
  const appearance = base === (theme.appearance === "dark") ? "dark" : "light";
  // As on web: seeds derive the unlisted colors, and a variant starts from the stock palette.
  const start = seeded
    ? createVividThemeColors(appearance, canvas, accent)
    : getStandardThemeColors(appearance);
  const colors = { ...start, ...listed };
  return (
    withReadableText(colors) ??
    withReadableText(createVividThemeColors(appearance, colors.canvas, colors.accent))
  );
}

const definitions = new WeakMap<EnvironmentTheme, ThemeDefinition | null>();

/** A published theme as the phone keeps it, or null when it has no usable colors. */
export function publishedThemeDefinition(theme: EnvironmentTheme): ThemeDefinition | null {
  let definition = definitions.get(theme);
  if (definition === undefined) {
    definition = makeDefinition(theme);
    definitions.set(theme, definition);
  }
  return definition;
}

function makeDefinition(theme: EnvironmentTheme): ThemeDefinition | null {
  if (RESERVED_THEME_IDS.has(theme.id)) return null;
  const palettes: Partial<Record<ThemeAppearance, ThemeColors>> = {};
  for (const base of [true, false]) {
    const colors = palette(theme, base);
    if (colors === null) continue;
    // The status colors of the app follow the appearance, so a dark page is a dark palette.
    const canvas = flattenThemeColor(themeColorToHex(colors.canvas) ?? "#ffffff", "#ffffff");
    palettes[isDarkThemeColor(canvas) ? "dark" : "light"] ??= colors;
  }
  const appearance = palettes[theme.appearance] === undefined ? otherOf(theme) : theme.appearance;
  const colors = palettes[appearance];
  if (colors === undefined) return null;
  const other = appearance === "dark" ? "light" : "dark";
  const variant = palettes[other];
  return {
    id: `${PREFIX}${theme.id}`,
    label: theme.name,
    appearance,
    colors,
    ...(variant === undefined ? {} : { variants: { [other]: variant } }),
  };
}

const otherOf = (theme: EnvironmentTheme) => (theme.appearance === "dark" ? "light" : "dark");

/** What the phone stores of the published themes, beside the added themes. */
export interface PublishedThemeRecord {
  /** The CSS family list of the text font that a theme asks for, by the id of the added theme. */
  readonly publishedThemeFonts: Readonly<Record<string, string>>;
  /** The default theme of the servers that this phone took last. */
  readonly publishedThemeFollowed: string;
  /** What the user had before the phone followed a published theme. */
  readonly publishedThemeReplaced: Readonly<Partial<Record<ThemeAppearance, string>>>;
}

export interface PublishedThemePreferences extends PublishedThemeRecord {
  readonly customThemes: ReadonlyArray<ThemeDefinition>;
  readonly lightThemeId: MobileThemeId;
  readonly darkThemeId: MobileThemeId;
}

/** What one connected or known server says about its themes. */
export interface PublishedThemeServer {
  /** `mobilePublishedThemes` of the server. */
  readonly enabled: boolean;
  /** Undefined until the server sent its themes on this connection. */
  readonly themes: ReadonlyArray<EnvironmentTheme> | undefined;
  readonly defaultTheme: string;
}

type ThemeIds = Pick<PublishedThemePreferences, "lightThemeId" | "darkThemeId">;

const idKey = (appearance: ThemeAppearance) =>
  appearance === "dark" ? ("darkThemeId" as const) : ("lightThemeId" as const);

const isPublishedId = (id: MobileThemeId) => id.startsWith(`custom:${PREFIX}`);

function changed(
  before: PublishedThemePreferences,
  after: PublishedThemePreferences,
): Partial<PublishedThemePreferences> | null {
  const patch = Object.fromEntries(
    Object.entries(after).filter(
      ([key, value]) => !Equal.equals(before[key as keyof PublishedThemePreferences], value),
    ),
  );
  return Object.keys(patch).length === 0 ? null : patch;
}

/** The setting went off: no published theme stays, and the user has their own theme again. */
function withoutPublishedThemes(before: PublishedThemePreferences): PublishedThemePreferences {
  const customThemes = before.customThemes.filter((theme) => !isPublishedTheme(theme));
  const ids: Partial<Record<keyof ThemeIds, MobileThemeId>> = {};
  for (const appearance of APPEARANCES) {
    const key = idKey(appearance);
    if (!isPublishedId(before[key])) continue;
    const replaced = before.publishedThemeReplaced[appearance];
    const available = resolveMobileThemeIds({ [key]: replaced, customThemes })[appearance];
    ids[key] = available;
  }
  return {
    ...before,
    ...ids,
    customThemes,
    publishedThemeFonts: {},
    publishedThemeFollowed: "",
    publishedThemeReplaced: {},
  };
}

/**
 * What changes on the phone, or null for nothing. A null server is known, but its settings are not
 * here yet. The theme in use stays when no server has it any more, until the user chooses another.
 */
export function publishedThemesPatch(
  before: PublishedThemePreferences,
  servers: ReadonlyArray<PublishedThemeServer | null>,
): Partial<PublishedThemePreferences> | null {
  const known = servers.filter((server) => server !== null);
  const enabled = known.filter((server) => server.enabled);
  if (enabled.length === 0) {
    // A server that did not answer yet can have the setting on.
    if (known.length === 0 || known.length < servers.length) return null;
    return changed(before, withoutPublishedThemes(before));
  }

  const published = new Map<string, ThemeDefinition>();
  const fonts: Record<string, string> = {};
  // Servers normally share their themes. When two differ, the first server in the list wins.
  for (const theme of enabled.flatMap((server) => server.themes ?? [])) {
    if (published.has(`${PREFIX}${theme.id}`)) continue;
    const definition = publishedThemeDefinition(theme);
    if (definition === null) continue;
    published.set(definition.id, definition);
    if (theme.fonts?.sans !== undefined) fonts[definition.id] = theme.fonts.sans;
  }
  const complete =
    known.length === servers.length && enabled.every((server) => server.themes !== undefined);
  const used = new Set<string>([before.lightThemeId, before.darkThemeId]);
  const kept = before.customThemes.filter((theme) => {
    if (!isPublishedTheme(theme) || published.has(theme.id)) return true;
    return !complete || used.has(customMobileThemeId(theme));
  });
  const customThemes = [
    ...kept.map((theme) => {
      const next = published.get(theme.id);
      published.delete(theme.id);
      return next === undefined || Equal.equals(next, theme) ? theme : next;
    }),
    ...published.values(),
  ];
  const publishedThemeFonts = Object.fromEntries(
    customThemes.flatMap((theme) => {
      const value =
        fonts[theme.id] ??
        (kept.includes(theme) ? before.publishedThemeFonts[theme.id] : undefined);
      return value === undefined ? [] : [[theme.id, value]];
    }),
  );
  const after = { ...before, customThemes, publishedThemeFonts };
  return changed(before, { ...after, ...followDefaultTheme(after, enabled) });
}

function followDefaultTheme(
  preferences: PublishedThemePreferences,
  enabled: ReadonlyArray<PublishedThemeServer>,
): Partial<PublishedThemePreferences> {
  const followed = enabled.find((server) => server.defaultTheme !== "")?.defaultTheme ?? "";
  if (followed === preferences.publishedThemeFollowed) return {};
  // Cleared: the phone keeps its theme, and the same default counts as new the next time.
  if (followed === "") return { publishedThemeFollowed: "" };
  const theme = preferences.customThemes.find(({ id }) => id === `${PREFIX}${followed}`);
  // The setting can arrive before the theme that it names.
  if (theme === undefined && (!isMobileThemeId(followed) || followed.startsWith("custom:"))) {
    return {};
  }
  const id = theme === undefined ? (followed as MobileThemeId) : customMobileThemeId(theme);
  const ids: Partial<Record<keyof ThemeIds, MobileThemeId>> = {};
  const replaced = { ...preferences.publishedThemeReplaced };
  // A theme with one palette changes only that appearance, and light, dark or system mode stays.
  for (const appearance of theme === undefined ? APPEARANCES : mobileThemeAppearances(theme)) {
    const key = idKey(appearance);
    if (!isPublishedId(preferences[key])) replaced[appearance] = preferences[key];
    ids[key] = id;
  }
  return { ...ids, publishedThemeFollowed: followed, publishedThemeReplaced: replaced };
}
