/**
 * Fork: the text font of the published theme in use. A theme names fonts as CSS families; only the
 * ones that the app has can show, and any other name keeps the font of the app. A font that the
 * user picked in Appearance wins. Limit: like the app's own font, it does not reach the Markdown
 * of messages, the terminal and diffs on Android, whose native views draw system fonts.
 */
import { fontOfFamilies } from "@t3tools/client-runtime/fork/publishedThemes";
import { findCustomMobileTheme } from "@t3tools/shared/mobileTheme";
import * as Atom from "effect/reactivity/Atom";
import { Appearance } from "nitro-ui-renderer";

import bricolageBold from "../assets/fonts/BricolageGrotesque_700Bold.ttf";
import bricolageMedium from "../assets/fonts/BricolageGrotesque_500Medium.ttf";
import bricolageRegular from "../assets/fonts/BricolageGrotesque_400Regular.ttf";
import { preferencesAtom } from "../state/preferences.ts";
import {
  type AppearanceTypography,
  type NativeFontNames,
  NATIVE_UI_FONT_NAMES,
  registerAssetOnce,
  type UiFontAssets,
  UI_FONT_ASSETS,
} from "./fonts.ts";

interface ThemeFont {
  readonly name: string;
  readonly assets: UiFontAssets;
  readonly native: NativeFontNames;
}

// A function, because `fonts.ts` is not evaluated yet when this file is.
const bundledFonts = (): ReadonlyArray<ThemeFont> => [
  {
    name: "Bricolage Grotesque",
    assets: { regular: bricolageRegular, medium: bricolageMedium, bold: bricolageBold },
    native: {
      regular: "BricolageGrotesque-Regular",
      medium: "BricolageGrotesque-Medium",
      bold: "BricolageGrotesque-Bold",
    },
  },
  {
    name: "DM Sans",
    assets: UI_FONT_ASSETS["dm-sans"],
    native: NATIVE_UI_FONT_NAMES["dm-sans"],
  },
];

const appearanceAtom = Atom.make((get) => {
  const read = () => (Appearance.getColorScheme() === "dark" ? "dark" : "light");
  const subscription = Appearance.addOnColorSchemeChangedListener(() => get.setSelf(read()));
  get.addFinalizer(() => subscription.remove());
  return read();
}).pipe(Atom.keepAlive, Atom.withLabel("nitro:fork-appearance"));

const themeFontAtom = Atom.make((get): ThemeFont | null => {
  const { lightThemeId, darkThemeId, publishedThemes, customThemes } = get(preferencesAtom);
  if (publishedThemes.length === 0) return null;
  const themeId = get(appearanceAtom) === "dark" ? darkThemeId : lightThemeId;
  const theme = findCustomMobileTheme(themeId, customThemes);
  return fontOfFamilies(theme?.style?.fonts?.sans, bundledFonts()) ?? null;
}).pipe(Atom.withLabel("nitro:fork-theme-font"));

/** Only `fonts.ts` may import this file: the two import each other, and `fonts.ts` must run last. */
export function withThemeFont(
  get: Atom.AtomContext,
  typography: AppearanceTypography,
): AppearanceTypography {
  const font = get(themeFontAtom);
  if (font === null) return typography;
  const offered = { ...typography, themeFont: font.name, key: `${typography.key}:${font.name}` };
  if (get(preferencesAtom).fontId !== null) return offered;
  const { regular, medium, bold } = font.assets;
  for (const asset of [regular, medium, bold]) registerAssetOnce(asset);
  return {
    ...offered,
    uiFonts: font.assets,
    nativeUiFonts: font.native,
    key: `${offered.key}:used`,
  };
}
