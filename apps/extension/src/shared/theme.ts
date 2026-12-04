import type { BrowserExtensionAppearance, EnvironmentTheme } from "@t3tools/contracts";
import { themeCssValueFetches, themeCssWithoutDeclarations } from "@t3tools/shared/themeCss";
import {
  BUILT_IN_THEMES,
  getThemeColorsForAppearance,
  T3_CODE_DARK_THEME_COLORS,
  T3_CODE_LIGHT_THEME_COLORS,
  THEME_COLOR_ROLES,
  type ThemeAppearance,
  type ThemeColorRole,
  type ThemeColors,
} from "@t3tools/shared/themePalettes";

const APP_THEME_VARIABLES: Readonly<Record<ThemeColorRole, string>> = {
  canvas: "--app-theme-canvas",
  chrome: "--app-theme-chrome",
  toolbar: "--app-theme-toolbar",
  toolbarForeground: "--app-theme-toolbar-foreground",
  toolbarBorder: "--app-theme-toolbar-border",
  toolbarControl: "--app-theme-toolbar-control",
  toolbarControlForeground: "--app-theme-toolbar-control-foreground",
  toolbarControlHover: "--app-theme-toolbar-control-hover",
  surface: "--app-theme-surface",
  surfaceRaised: "--app-theme-surface-raised",
  surfaceOverlay: "--app-theme-surface-overlay",
  text: "--app-theme-text",
  textMuted: "--app-theme-text-muted",
  border: "--app-theme-border",
  input: "--app-theme-input",
  focus: "--app-theme-focus",
  accent: "--app-theme-accent",
  accentForeground: "--app-theme-accent-foreground",
  secondary: "--app-theme-secondary",
  secondaryForeground: "--app-theme-secondary-foreground",
  muted: "--app-theme-muted",
  mutedForeground: "--app-theme-muted-foreground",
  placeholder: "--app-theme-placeholder",
  secondaryLabel: "--app-theme-secondary-label",
  iconMuted: "--app-theme-icon-muted",
  error: "--app-theme-error",
  errorForeground: "--app-theme-error-foreground",
  errorSurface: "--app-theme-error-surface",
  warning: "--app-theme-warning",
  warningForeground: "--app-theme-warning-foreground",
  warningSurface: "--app-theme-warning-surface",
  update: "--app-theme-update",
  updateForeground: "--app-theme-update-foreground",
  updateSurface: "--app-theme-update-surface",
  accentSurface: "--app-theme-accent-surface",
  accentSurfaceForeground: "--app-theme-accent-surface-foreground",
  messageSurface: "--app-theme-message-surface",
  messageForeground: "--app-theme-message-foreground",
  messageAction: "--app-theme-message-action",
  messageActionForeground: "--app-theme-message-action-foreground",
  messageActionHover: "--app-theme-message-action-hover",
  codeBackground: "--app-theme-code-background",
  codeForeground: "--app-theme-code-foreground",
  searchMatchBackground: "--app-theme-search-match-background",
  searchMatchForeground: "--app-theme-search-match-foreground",
  searchMatchActiveBackground: "--app-theme-search-match-active-background",
  searchMatchActiveForeground: "--app-theme-search-match-active-foreground",
  sidebar: "--app-theme-sidebar",
  sidebarForeground: "--app-theme-sidebar-foreground",
  sidebarMutedForeground: "--app-theme-sidebar-muted-foreground",
  sidebarControlSurface: "--app-theme-sidebar-control-surface",
  sidebarRowHover: "--app-theme-sidebar-row-hover",
  sidebarRowActive: "--app-theme-sidebar-row-active",
  sidebarRowSelected: "--app-theme-sidebar-row-selected",
  sidebarBorder: "--app-theme-sidebar-border",
  terminalBackground: "--app-theme-terminal-background",
  terminalForeground: "--app-theme-terminal-foreground",
  terminalCursor: "--app-theme-terminal-cursor",
  terminalSelection: "--app-theme-terminal-selection-background",
  terminalScrollbar: "--app-theme-terminal-scrollbar",
  terminalScrollbarHover: "--app-theme-terminal-scrollbar-hover",
};

export interface ResolvedExtensionTheme {
  readonly themeId: string | null;
  readonly appearance: ThemeAppearance;
  readonly cssVariables: Readonly<Record<string, string>>;
  readonly dataAttributes: Readonly<Record<string, string>>;
  readonly sanitizedCss: string;
  readonly icons: Readonly<Record<string, string>> | null;
}

export function detectSystemAppearance(): ThemeAppearance {
  if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
    return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  }
  return "dark";
}

function resolveAppearanceMode(
  appearance: BrowserExtensionAppearance | null,
  fallback: ThemeAppearance,
): ThemeAppearance {
  if (!appearance) return fallback;
  if (appearance.defaultAppearance === "light" || appearance.defaultAppearance === "dark") {
    return appearance.defaultAppearance;
  }
  if (appearance.defaultTheme === "light" || appearance.defaultTheme === "dark") {
    return appearance.defaultTheme;
  }
  if (appearance.theme) {
    if (appearance.theme.variants?.light && appearance.theme.variants?.dark) {
      return fallback;
    }
    return appearance.theme.appearance;
  }
  return fallback;
}

function colorsForEnvironmentTheme(
  theme: EnvironmentTheme,
  appearance: ThemeAppearance,
): ThemeColors {
  const base = appearance === "dark" ? T3_CODE_DARK_THEME_COLORS : T3_CODE_LIGHT_THEME_COLORS;
  const variant = theme.variants?.[appearance];
  const merged: Record<string, string> = { ...base };

  const applyPartial = (source: Readonly<Record<string, string | undefined>> | undefined) => {
    if (!source) return;
    for (const role of THEME_COLOR_ROLES) {
      const value = source[role];
      if (typeof value === "string" && value.trim().length > 0) {
        merged[role] = value.trim();
      }
    }
  };

  if (theme.appearance === appearance || !variant) {
    applyPartial(theme.colors);
  }
  applyPartial(variant);
  return merged as ThemeColors;
}

/**
 * Sanitize custom theme CSS against remote fetches and adapt document-root selectors
 * (`:root`, `html`) to match our Shadow DOM theme root (`[data-t3-theme-root]`) so
 * custom T3 themes style extension cards identically to T3 Code itself.
 */
export function adaptThemeCssForShadowRoot(rawCss: string | undefined): string {
  if (!rawCss || !rawCss.trim()) return "";
  const stripped = themeCssWithoutDeclarations(rawCss, (candidate) =>
    themeCssValueFetches(candidate),
  );
  // Strip @import rules so theme CSS can never make outbound network requests.
  const withoutImports = stripped.replace(/@import\b[^;]*;?/gi, "");
  // Rewrite :root and html selectors so they match the extension theme root element.
  return withoutImports
    .replace(/\bhtml(?=(?:\[|\.|::|:|\s|,|>|~|\+|$))/gi, "[data-t3-theme-root]")
    .replace(/:root(?=(?:\[|\.|::|:|\s|,|>|~|\+|$))/g, "[data-t3-theme-root]");
}

export function resolveExtensionTheme(
  appearance: BrowserExtensionAppearance | null,
  systemAppearance: ThemeAppearance = detectSystemAppearance(),
): ResolvedExtensionTheme {
  const mode = resolveAppearanceMode(appearance, systemAppearance);
  const envTheme = appearance?.theme ?? null;
  const themeId = envTheme?.id ?? appearance?.defaultTheme ?? null;

  let colors: ThemeColors | null = null;
  let effectiveThemeId: string | null = null;

  if (envTheme) {
    colors = colorsForEnvironmentTheme(envTheme, mode);
    effectiveThemeId = envTheme.id;
  } else if (themeId && themeId !== "light" && themeId !== "dark" && themeId !== "system") {
    const builtIn = BUILT_IN_THEMES.find((candidate) => candidate.id === themeId);
    if (builtIn) {
      colors = getThemeColorsForAppearance(builtIn, mode);
      effectiveThemeId = builtIn.id;
    }
  }

  const cssVariables: Record<string, string> = {};
  const dataAttributes: Record<string, string> = {};

  if (colors && effectiveThemeId) {
    dataAttributes["data-theme-id"] = effectiveThemeId;
    for (const role of THEME_COLOR_ROLES) {
      cssVariables[APP_THEME_VARIABLES[role]] = colors[role];
    }
  }

  if (envTheme?.radius) {
    cssVariables["--radius"] = envTheme.radius;
    dataAttributes["data-theme-radius"] = envTheme.radius;
  }
  if (envTheme?.borderWidth) {
    cssVariables["--theme-border-width"] = envTheme.borderWidth;
    dataAttributes["data-theme-border-width"] = envTheme.borderWidth;
  }
  if (envTheme?.shadow) {
    cssVariables["--theme-shadow"] = envTheme.shadow;
    dataAttributes["data-theme-shadow"] = envTheme.shadow;
  }
  if (envTheme?.canvasPattern && envTheme.canvasPattern !== "none") {
    dataAttributes["data-canvas-pattern"] = envTheme.canvasPattern;
    if (envTheme.canvasPatternColor) {
      cssVariables["--theme-canvas-pattern-color"] = envTheme.canvasPatternColor;
    }
  }
  if (envTheme?.fonts?.sans) {
    cssVariables["--font-sans"] = envTheme.fonts.sans;
  }
  if (envTheme?.fonts?.code) {
    cssVariables["--font-mono"] = envTheme.fonts.code;
  }

  return {
    themeId: effectiveThemeId,
    appearance: mode,
    cssVariables,
    dataAttributes,
    sanitizedCss: adaptThemeCssForShadowRoot(envTheme?.css),
    icons: envTheme?.icons ?? null,
  };
}
