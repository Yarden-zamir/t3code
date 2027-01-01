import { type ClientSettings } from "@t3tools/contracts/settings";
import {
  MAX_TOOLTIP_SHORTCUT_LIMIT,
  MIN_TOOLTIP_SHORTCUT_LIMIT,
} from "@t3tools/contracts/forkSettings";

import { useClientSettings, updateClientSettings } from "../../hooks/useSettings";
import { BoundedIntegerInput } from "./BoundedIntegerInput";
import { SettingsRow } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";
import { ClientSettingReset, ClientSwitchRow } from "./ForkSwitchRow";

/** Fork: `keyboardFocusLevels`, Escape and arrow keys move focus between areas of the screen. */
export function KeyboardFocusLevelsSettingsRow() {
  return (
    <ClientSwitchRow
      setting="keyboardFocusLevels"
      id="keyboard-focus-levels"
      description="Escape moves focus from the composer to the timeline, then to the sidebar. Arrow keys move a cursor there to open threads, switch tabs and cite parts of messages."
      resetLabel="Reset keyboard focus levels to default"
    />
  );
}

/** Fork: `focusLevelHighlight`, the outline fade on the area that takes keyboard focus. */
export function FocusLevelHighlightSettingsRow() {
  return (
    <ClientSwitchRow
      setting="focusLevelHighlight"
      id="focus-level-highlight"
      description="Briefly outline the composer, timeline, sidebar or right panel when a key moves focus to it."
      resetLabel="Reset focus highlight to default"
    />
  );
}

/** Fork: `tooltipShortcuts`, tooltips, menus and the command palette name the keys of an action. */
export function TooltipShortcutsSettingsRow() {
  return (
    <ClientSwitchRow
      setting="tooltipShortcuts"
      id="tooltip-shortcuts"
      description="Show the keyboard shortcuts of actions in tooltips, menus and the command palette."
      resetLabel="Reset shortcuts in tooltips to default"
    />
  );
}

const selectShortcutLimit = (settings: ClientSettings) => settings.tooltipShortcutLimit;

/** Fork: `tooltipShortcutLimit`, the most keys one tooltip shows before "+N". */
export function TooltipShortcutLimitSettingsRow() {
  const searchableSetting = useSearchableSetting();
  const limit = useClientSettings(selectShortcutLimit);
  return (
    <SettingsRow
      {...searchableSetting("tooltip-shortcut-limit")}
      description="The most keys one tooltip shows. More show as +N; Settings → Keybindings lists them all."
      resetAction={
        <ClientSettingReset
          setting="tooltipShortcutLimit"
          label="Reset keys per tooltip to default"
        />
      }
      control={
        <BoundedIntegerInput
          value={limit}
          min={MIN_TOOLTIP_SHORTCUT_LIMIT}
          max={MAX_TOOLTIP_SHORTCUT_LIMIT}
          onCommit={(value) => void updateClientSettings({ tooltipShortcutLimit: value })}
          aria-label="Keys per tooltip"
        />
      }
    />
  );
}
