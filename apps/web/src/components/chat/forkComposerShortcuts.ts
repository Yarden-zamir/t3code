import type { ComposerHandleRef } from "../../composerHandleContext";
import { COMPOSER_EDITOR_SELECTOR } from "../focusLevels/focusLevels";
import type { ChatComposerHandle } from "./ChatComposer";
import { isPlainEnter } from "./plainEnter";

/** A `composer.send*` command, from its key or a row click. A key it does not take goes on to the editor. */
export const submit =
  (composerRef: ComposerHandleRef, command: Parameters<ChatComposerHandle["submitCommand"]>[0]) =>
  ({ event }: { readonly event: KeyboardEvent }) => {
    if (event.isComposing || event.keyCode === 229 || isPlainEnter(event)) return false;
    // A key outside the editor, such as in a rename field, does not send. A synthetic run has no target.
    if (
      event.target !== null &&
      !(event.target instanceof Element && event.target.closest(COMPOSER_EDITOR_SELECTOR))
    )
      return false;
    if (event.repeat) return;
    if (composerRef.current?.submitCommand(command, event) !== true) return false;
  };
