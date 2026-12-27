import type { KeybindingCommand } from "@t3tools/contracts/keybindings";
import type { ReactNode } from "react";

/** Fork: the members that the fork adds to `ChatComposerHandle`. */
export interface ForkComposerHandle {
  canCompactContext: () => boolean;
  /** Sends as a `composer.send*` command does from its key; false when it does not apply now. */
  submitCommand: (command: KeybindingCommand, key?: KeyboardEvent) => boolean;
  /** Whether the composer shows the "Compact before send" toggle. */
  isCompactBeforeSendShown: () => boolean;
  toggleCompactBeforeSend: () => void;
}

/** Fork: the props that the fork adds to `ChatComposerProps`. */
export interface ForkComposerProps {
  /** Fork: a control before the model picker, the Terminal mode toggle of a draft. */
  forkLeadingControl?: ReactNode;
}
