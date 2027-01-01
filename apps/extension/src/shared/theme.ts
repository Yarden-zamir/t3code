import type { BrowserExtensionAppearance } from "@t3tools/contracts/forkExtension";
import type { EnvironmentTheme } from "@t3tools/contracts/server";
import { themeCssValueFetches, themeCssWithoutDeclarations } from "@t3tools/shared/themeCss";
import {
  APP_THEME_VARIABLES,
  BUILT_IN_THEMES,
  getThemeColorsForAppearance,
  T3_CODE_DARK_THEME_COLORS,
  T3_CODE_LIGHT_THEME_COLORS,
  THEME_COLOR_ROLES,
  type ThemeAppearance,
  type ThemeColors,
} from "@t3tools/shared/themePalettes";

export interface ResolvedExtensionTheme {
  readonly themeId: string | null;
  readonly appearance: ThemeAppearance;
  readonly cssVariables: Readonly<Record<string, string>>;
  readonly dataAttributes: Readonly<Record<string, string>>;
  readonly sanitizedCss: string;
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
  };
}
