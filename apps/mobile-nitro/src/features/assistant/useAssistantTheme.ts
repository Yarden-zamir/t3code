import { useAtomValue } from "@effect/atom-react";

import { preferencesAtom } from "../../state/preferences.ts";
import { type Theme, themeFor } from "../../ui/theme.ts";
import { assistantPanelAtom } from "./forkAssistant.ts";

/** Fork: `useTheme` for the panel, whose window can be dark while the app's window is not yet. */
export function useAssistantTheme(): Theme {
  const isDark = useAtomValue(assistantPanelAtom, (panel) => panel?.isDark === true);
  const themeId = useAtomValue(preferencesAtom, (preferences) =>
    isDark ? preferences.darkThemeId : preferences.lightThemeId,
  );
  const customThemes = useAtomValue(preferencesAtom, (preferences) => preferences.customThemes);
  return themeFor(themeId, isDark ? "dark" : "light", customThemes);
}
