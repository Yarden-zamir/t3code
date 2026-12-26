import type { ResolvedKeybindingsConfig } from "@t3tools/contracts/keybindings";

import { ShortcutTooltip } from "../focusLevels/ShortcutHint";
import { composerTriggerCommands } from "./composerModelShortcuts";

/** Fork: the composer trigger names the keys of each command it runs in a tooltip. */
export const composerTriggerTooltip = (
  props: {
    readonly isComposerOwned?: boolean;
    readonly keybindings?: ResolvedKeybindingsConfig;
    readonly triggerShortcuts?: string;
  },
  label: string,
) =>
  props.isComposerOwned && props.keybindings ? (
    <ShortcutTooltip
      command={composerTriggerCommands(props.triggerShortcuts)}
      label={label}
      side="top"
      render={<button type="button" />}
    />
  ) : undefined;
