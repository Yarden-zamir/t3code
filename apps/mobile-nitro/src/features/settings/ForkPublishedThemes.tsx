import { isPublishedTheme } from "@t3tools/client-runtime/fork/publishedThemes";
import type { ThemeDefinition } from "@t3tools/shared/themePalettes";
import { msg, type Msg } from "gt-i18n";

import { useMessages } from "../../i18n/messages.ts";
import { savePreferences } from "../../state/preferences.ts";
import type { MobileFontId } from "../../state/preferences.logic.ts";
import type { AppearanceTypography } from "../../ui/fonts.ts";
import { Note } from "./controls.tsx";
import { CustomThemeMenu } from "./CustomThemes.tsx";

/** Fork: where the published themes come from, under the theme grid. Nothing without any. */
export function PublishedThemesNote(props: { readonly themes: ReadonlyArray<ThemeDefinition> }) {
  const m = useMessages();
  const names = props.themes.filter(isPublishedTheme).map((theme) => theme.label);
  if (names.length === 0) return null;
  return (
    <Note>
      {m(
        msg`From your machines: ${{ names: names.join(", ") }}. When their default theme changes, this phone takes it too. Your own choice stays until then.`,
      )}
    </Note>
  );
}

/** Fork: a published theme changes only on its machine, so it has no menu to edit or remove it. */
export function addedThemeMenu(theme: ThemeDefinition) {
  return isPublishedTheme(theme) ? undefined : <CustomThemeMenu theme={theme} />;
}

const THEME_FONT = "theme";

interface FontChoice {
  readonly id: MobileFontId;
  readonly label: string | Msg;
  readonly detail?: string | Msg;
}

/** Fork: the Font row, which also offers the font of the theme in use when the app has it. */
export function fontRowProps(
  choices: ReadonlyArray<FontChoice>,
  { fontId, themeFont }: AppearanceTypography,
  userFont: MobileFontId | null,
) {
  const themeChoice = {
    id: THEME_FONT,
    label: themeFont ?? "",
    detail: msg({ context: "font choice: the color theme in use asks for it" })`From the theme`,
  } as const;
  const selected: MobileFontId | typeof THEME_FONT =
    themeFont === undefined ? fontId : (userFont ?? THEME_FONT);
  return {
    choices: themeFont === undefined ? choices : [themeChoice, ...choices],
    selected,
    // Without a font of the user, the theme decides.
    onSelect: (id: MobileFontId | typeof THEME_FONT) =>
      void savePreferences({ fontId: id === THEME_FONT ? null : id }),
  };
}
