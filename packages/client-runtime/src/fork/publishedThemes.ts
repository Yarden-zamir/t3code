/**
 * Fork: the themes that servers publish, on the phone (`mobilePublishedThemes`). They are kept
 * apart from the themes and the choice of the owner. `withPublishedThemes` puts them together when
 * the app reads its preferences, so everything that draws an added theme draws a published one too.
 */
import type { EnvironmentTheme } from "@t3tools/contracts/server";
import {
  customMobileThemeId,
  DEFAULT_MOBILE_THEME_ID,
  flattenThemeColor,
  getCustomMobileThemeVariables,
  isDarkThemeColor,
  isMobileThemeId,
  mobileThemeAppearances,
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

export function isPublishedTheme(theme: { readonly id: string }): boolean {
  return theme.id.startsWith(PREFIX);
}

/** Nitro draws the text color on all of these. On Android it swaps some of them. */
const PAGE_SURFACES = [
  "chrome",
  "toolbar",
  "toolbarControlHover",
  "surface",
  "surfaceRaised",
  "surfaceOverlay",
  "muted",
  "secondary",
  "codeBackground",
  "sidebar",
  "sidebarRowHover",
  "sidebarRowActive",
] as const satisfies ReadonlyArray<ThemeColorRole>;
/** Android lifts a dark card off the page and the bars by this much, which costs text contrast. */
const CARD_LIFT = 1.2;

/** Text and the surfaces of its own; `card` is the grouped card that Nitro picks. */
const TEXT_SURFACES: ReadonlyArray<
  readonly [ThemeColorRole, ReadonlyArray<ThemeColorRole | "card">, number?]
> = [
  ["sidebarForeground", ["canvas", "sidebar", "sidebarRowHover", "sidebarRowActive"]],
  ["toolbarForeground", ["canvas", "toolbar"]],
  ["textMuted", ["canvas", "surface", "muted", "card"]],
  ["mutedForeground", ["canvas", "surface", "muted", "card"]],
  ["placeholder", ["canvas", "surface", "muted", "card"]],
  ["secondaryLabel", ["canvas", "surface", "muted", "card"]],
  ["sidebarMutedForeground", ["canvas", "sidebar", "sidebarRowHover"]],
  ["iconMuted", ["canvas", "surface", "muted", "card"], 3],
  ["errorForeground", ["canvas", "surface", "card"]],
  ["warningForeground", ["canvas", "surface", "card"]],
  ["toolbarControlForeground", ["toolbarControl"]],
  ["accentForeground", ["accent"]],
  ["secondaryForeground", ["secondary"]],
  ["updateForeground", ["updateSurface"]],
  ["accentSurfaceForeground", ["accentSurface"]],
  ["messageForeground", ["messageSurface"]],
  ["messageActionForeground", ["messageAction"]],
  ["codeForeground", ["codeBackground"]],
  ["terminalForeground", ["terminalBackground"]],
];

/**
 * `colors` as Nitro can draw them. One text color stands on many surfaces, so a surface that it
 * cannot be read on moves toward the page color, and then each text color moves off its surfaces.
 */
function withReadableText(colors: ThemeColors): ThemeColors {
  const canvas = flattenThemeColor(themeColorToHex(colors.canvas) ?? "#ffffff", "#ffffff");
  const appearance = isDarkThemeColor(canvas) ? "dark" : "light";
  const hex = Object.fromEntries(
    THEME_COLOR_ROLES.map((role) => [
      role,
      flattenThemeColor(themeColorToHex(colors[role]) ?? canvas, canvas),
    ]),
  ) as Record<ThemeColorRole, string>;
  const fit = (surface: ThemeColorRole, text: string, minimum: number) => {
    for (let step = 1; themeColorContrastRatio(text, hex[surface]) < minimum && step <= 10; step++)
      hex[surface] = flattenThemeColor(rgba(canvas, step / 10), hex[surface]);
  };
  hex.text = themeColorWithContrast(hex.text, canvas, 4.5 * CARD_LIFT);
  const minimum = Math.min(4.5 * CARD_LIFT, themeColorContrastRatio(hex.text, canvas));
  for (const surface of PAGE_SURFACES) fit(surface, hex.text, minimum);
  const drawnCards = () => {
    const card = getCustomMobileThemeVariables(hex, appearance)["--color-grouped-card"];
    const lifted = themeColorWithContrast(card, [canvas, hex.sidebar], CARD_LIFT);
    return appearance === "dark" ? [card, lifted] : [card];
  };
  // On a gray page the lifted card can come too near to the text. A card further from the text needs no lift.
  const away = isDarkThemeColor(hex.text) ? "#ffffff" : "#000000";
  const unreadable = (card: string) => themeColorContrastRatio(hex.text, card) < 4.5;
  for (let step = 1; drawnCards().some(unreadable) && step <= 10; step++)
    hex.muted = flattenThemeColor(rgba(away, step / 10), hex.muted);
  const cards = drawnCards();
  for (const [text, surfaces, ratio = 4.5] of TEXT_SURFACES) {
    const behind = surfaces.flatMap((surface) => (surface === "card" ? cards : hex[surface]));
    hex[text] = themeColorWithContrast(hex[text], behind, ratio);
  }
  fit("errorSurface", hex.errorForeground, 4.5);
  fit("warningSurface", hex.warningForeground, 4.5);
  const result = { ...colors };
  const checked = ["text", ...PAGE_SURFACES, ...TEXT_SURFACES.map(([text]) => text)] as const;
  for (const role of [...checked, "canvas", "errorSurface", "warningSurface"] as const) {
    // A color that needed no repair keeps the exact value of the theme.
    if (hex[role] === themeColorToHex(colors[role])) continue;
    result[role] = toCanonicalThemeColor(hex[role]) ?? colors[role];
  }
  return result;
}

function rgba(color: string, alpha: number): string {
  return `${color}${Math.round(alpha * 255)
    .toString(16)
    .padStart(2, "0")}`;
}

/** The colors of the roles that the app knows. A theme file can hold any other name and value. */
function listedColors(colors: Readonly<Record<string, string>> | undefined) {
  const listed: Partial<Record<ThemeColorRole, string>> = {};
  if (colors === undefined) return listed;
  for (const role of THEME_COLOR_ROLES) {
    const color = Object.hasOwn(colors, role) ? toCanonicalThemeColor(colors[role]) : null;
    if (color !== null) listed[role] = color;
  }
  return listed;
}

/** One palette of a theme; `undefined` when the theme has none, `null` when it is unusable. */
function palette(theme: EnvironmentTheme, appearance: ThemeAppearance) {
  const { canvas, accent } = theme;
  const isBase = appearance === theme.appearance;
  const seeded = isBase && canvas !== undefined && accent !== undefined;
  const source = isBase ? theme.colors : theme.variants?.[appearance];
  if (!isBase && source === undefined) return undefined;
  const listed = listedColors(source);
  if (!seeded && Object.keys(listed).length === 0) return null;
  // As on web: seeds derive the unlisted colors, and a variant starts from the stock palette.
  const start = seeded
    ? createVividThemeColors(appearance, canvas, accent)
    : getStandardThemeColors(appearance);
  return withReadableText({ ...start, ...listed });
}

const palettes = new WeakMap<
  EnvironmentTheme,
  Partial<Record<ThemeAppearance, ThemeColors | null>>
>();

function palettesOf(theme: EnvironmentTheme) {
  const known = palettes.get(theme);
  if (known !== undefined) return known;
  const result: Partial<Record<ThemeAppearance, ThemeColors | null>> = {};
  const other = theme.appearance === "dark" ? "light" : "dark";
  for (const appearance of [theme.appearance, other] as const) {
    const colors = palette(theme, appearance);
    if (colors === undefined) continue;
    // The status colors of the app follow the appearance, so a dark page is a dark palette.
    const drawn =
      colors === null
        ? appearance
        : isDarkThemeColor(themeColorToHex(colors.canvas) ?? "#ffffff")
          ? "dark"
          : "light";
    result[drawn] ??= colors;
  }
  palettes.set(theme, result);
  return result;
}

/**
 * A published theme as the phone keeps it, or null when it has no usable colors. A palette that
 * became unusable stays as it is in `previous`.
 */
export function publishedThemeDefinition(
  theme: EnvironmentTheme,
  previous?: ThemeDefinition,
): ThemeDefinition | null {
  if (RESERVED_THEME_IDS.has(theme.id)) return null;
  const published = palettesOf(theme);
  const colorsOf = (appearance: ThemeAppearance) =>
    published[appearance] === null
      ? previous?.appearance === appearance
        ? previous.colors
        : previous?.variants?.[appearance]
      : published[appearance];
  const other = theme.appearance === "dark" ? "light" : "dark";
  const appearance = colorsOf(theme.appearance) === undefined ? other : theme.appearance;
  const colors = colorsOf(appearance);
  if (colors === undefined) return null;
  const variant = appearance === other ? undefined : colorsOf(other);
  return {
    id: `${PREFIX}${theme.id}`,
    label: theme.name,
    appearance,
    colors,
    ...(variant === undefined ? {} : { variants: { [other]: variant } }),
    ...(theme.fonts?.sans === undefined ? {} : { style: { fonts: { sans: theme.fonts.sans } } }),
  };
}

/** The first of `fonts` that a CSS family list names. A theme can name anything there. */
export function fontOfFamilies<Font extends { readonly name: string }>(
  families: string | undefined,
  fonts: ReadonlyArray<Font>,
): Font | undefined {
  const names = families?.split(",").map((name) => name.replaceAll(/["']/g, "").trim()) ?? [];
  return names
    .map((name) => fonts.find((font) => font.name.toLowerCase() === name.toLowerCase()))
    .find((font) => font !== undefined);
}

/** A default theme of one server. `mark` is its `defaultThemeSetAt`, only to tell a new one. */
export interface SeenDefaultTheme {
  readonly themeId: MobileThemeId;
  readonly mark: string;
}

/** What the phone stores beside the preferences of the owner. */
export interface PublishedThemeRecord {
  /** The offered themes, and the last good version of the ones in use. */
  readonly publishedThemes: ReadonlyArray<ThemeDefinition>;
  /** The default theme that shows in place of the owner's choice. */
  readonly followedTheme: { readonly server: string; readonly themeId: MobileThemeId } | null;
  /** The last default theme of each server. */
  readonly seenDefaultThemes: Readonly<Record<string, SeenDefaultTheme>>;
}

interface ThemePreferences extends PublishedThemeRecord {
  readonly customThemes: ReadonlyArray<ThemeDefinition>;
  readonly lightThemeId: MobileThemeId;
  readonly darkThemeId: MobileThemeId;
}

const THEME_KEYS = ["lightThemeId", "darkThemeId"] as const;

let merged: Pick<ThemePreferences, "customThemes" | "publishedThemes"> & {
  readonly all: ReadonlyArray<ThemeDefinition>;
} = { customThemes: [], publishedThemes: [], all: [] };

/** The preferences as the app draws them. What the owner saved stays as it is. */
export function withPublishedThemes<P extends ThemePreferences>(own: P): P {
  const { customThemes, publishedThemes, followedTheme } = own;
  if (publishedThemes.length === 0 && followedTheme === null) return own;
  // The same list for the same themes, so other preferences render no theme again.
  if (merged.customThemes !== customThemes || merged.publishedThemes !== publishedThemes) {
    merged = { customThemes, publishedThemes, all: [...customThemes, ...publishedThemes] };
  }
  const themeId = followedTheme?.themeId;
  const published = publishedThemes.find((theme) => customMobileThemeId(theme) === themeId);
  const appearances = published
    ? mobileThemeAppearances(published)
    : themeId === undefined || themeId.startsWith("custom:")
      ? []
      : (["light", "dark"] as const);
  const followed = appearances.map((appearance) => [`${appearance}ThemeId`, themeId]);
  return { ...own, customThemes: merged.all, ...Object.fromEntries(followed) };
}

/**
 * A change that the app saves, as a change of what the owner has. `shown` is what the app drew.
 * With an own choice the phone follows nothing until a server has a new default theme.
 */
export function ownThemeChanges<P extends Partial<ThemePreferences>>(
  patch: P,
  shown: ThemePreferences,
): P {
  const own = { ...patch };
  if (patch.customThemes) {
    Object.assign(own, { customThemes: patch.customThemes.filter((t) => !isPublishedTheme(t)) });
  }
  for (const key of THEME_KEYS) if (own[key] === shown[key]) delete own[key];
  const chosen = THEME_KEYS.some((key) => own[key] !== undefined);
  return chosen ? { ...own, followedTheme: null } : own;
}

/** What one server of this phone says about its themes. */
export interface PublishedThemeServer {
  readonly id: string;
  /** Undefined until its settings are here. */
  readonly enabled: boolean | undefined;
  readonly defaultTheme: string;
  readonly defaultThemeSetAt: string;
  /** Undefined until the server sent its themes on this connection. */
  readonly themes: ReadonlyArray<EnvironmentTheme> | undefined;
}

/** The next record, or null for no change. A server that has not answered changes nothing. */
export function publishedThemeChanges(
  before: ThemePreferences,
  servers: ReadonlyArray<PublishedThemeServer>,
): PublishedThemeRecord | null {
  if (servers.length === 0) return null;
  const enabled = servers.filter((server) => server.enabled === true);
  const stored = new Map(before.publishedThemes.map((theme) => [theme.id, theme]));
  const defaults = followDefaultTheme(before, servers, stored);
  const { followedTheme } = defaults;

  const offered = new Map<string, ThemeDefinition>();
  for (const server of enabled) {
    for (const theme of server.themes ?? []) {
      const id = `${PREFIX}${theme.id}`;
      // When two servers differ, the followed one decides its theme, and else the first.
      if (offered.has(id)) continue;
      if (followedTheme?.themeId === `custom:${id}` && followedTheme.server !== server.id) continue;
      const definition = publishedThemeDefinition(theme, stored.get(id));
      if (definition !== null) offered.set(id, definition);
    }
  }
  const complete =
    servers.every((server) => server.enabled !== undefined) &&
    enabled.every((server) => server.themes !== undefined);
  const inUse = [before.lightThemeId, before.darkThemeId, followedTheme?.themeId];
  const publishedThemes = [
    ...before.publishedThemes.flatMap((theme) => {
      const keeps = !complete || (enabled.length > 0 && inUse.includes(customMobileThemeId(theme)));
      return offered.get(theme.id) ?? (keeps ? theme : []);
    }),
    ...[...offered.values()].filter((theme) => !stored.has(theme.id)),
  ];
  const next = { publishedThemes, ...defaults };
  const unchanged = Object.entries(next).every(([key, value]) =>
    Equal.equals(value, before[key as keyof PublishedThemeRecord]),
  );
  return unchanged ? null : next;
}

/** The theme id of a server's default theme; undefined without one, or while it has no colors. */
function defaultThemeId(
  { defaultTheme, defaultThemeSetAt, themes }: PublishedThemeServer,
  stored: ReadonlyMap<string, ThemeDefinition>,
): MobileThemeId | undefined {
  // Empty with a time, the stock theme was set.
  if (defaultTheme === "") return defaultThemeSetAt === "" ? undefined : DEFAULT_MOBILE_THEME_ID;
  const theme = themes?.find(({ id }) => id === defaultTheme);
  const id = `${PREFIX}${defaultTheme}`;
  if (theme) {
    return publishedThemeDefinition(theme, stored.get(id))
      ? customMobileThemeId({ id })
      : undefined;
  }
  return isMobileThemeId(defaultTheme) && !defaultTheme.startsWith("custom:")
    ? defaultTheme
    : undefined;
}

/** Follows a default theme that is new since this phone last saw the defaults of its servers. */
function followDefaultTheme(
  before: ThemePreferences,
  servers: ReadonlyArray<PublishedThemeServer>,
  stored: ReadonlyMap<string, ThemeDefinition>,
): Pick<PublishedThemeRecord, "followedTheme" | "seenDefaultThemes"> {
  // A removed server and one that stopped publishing are forgotten.
  const present = servers.filter((server) => server.enabled !== false);
  const seen = Object.fromEntries(
    Object.entries(before.seenDefaultThemes).filter(([id]) => present.some((s) => s.id === id)),
  );
  let followed = before.followedTheme;
  if (followed !== null && !present.some(({ id }) => id === followed?.server)) {
    // Another machine with the same default theme takes over.
    const { themeId } = followed;
    const heir = present.find(({ id }) => seen[id]?.themeId === themeId);
    followed = heir === undefined ? null : { server: heir.id, themeId };
  }
  // A first default theme never replaces a choice of the owner, or a default seen before.
  const untouched =
    followed === null &&
    Object.keys(seen).length === 0 &&
    THEME_KEYS.every((key) => before[key] === DEFAULT_MOBILE_THEME_ID);

  const now = present.flatMap((server) => {
    const themeId = server.enabled ? defaultThemeId(server, stored) : undefined;
    if (themeId === undefined) return [];
    return [{ server: server.id, themeId, mark: server.defaultThemeSetAt }];
  });
  const fresh = now.filter(({ server, themeId, mark }) => {
    const last = seen[server];
    if (last === undefined) return untouched;
    if (last.themeId === themeId && last.mark === mark) return false;
    // Machines that share a default theme each take it at their own time.
    const elsewhere = Object.entries(seen).some(
      ([id, other]) => id !== server && other.themeId === themeId,
    );
    return themeId !== followed?.themeId && !elsewhere;
  });
  const [newest] = fresh.sort((a, b) =>
    a.mark === b.mark ? order(a.server, b.server) : order(b.mark, a.mark),
  );
  for (const { server, themeId, mark } of now) seen[server] = { themeId, mark };
  return {
    followedTheme: newest ? { server: newest.server, themeId: newest.themeId } : followed,
    seenDefaultThemes: seen,
  };
}

const order = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
