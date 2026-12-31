import type { ScopedThreadRef } from "@t3tools/contracts/environment";

/** What the app's composers do with a message that comes back. */
export interface ComposerPort<File> {
  /** A dictation that is running stays, but its text waits for the owner too. */
  readonly cancelPendingSend: (key: string) => void;
  /** Ahead of what was written and attached since, in one step. */
  readonly restore: (ref: ScopedThreadRef, key: string, text: string, files: File[]) => void;
  /** Shows the saved draft in the composer, when that is on the screen. */
  readonly show: (ref: ScopedThreadRef, key: string) => void;
}

/**
 * Puts a message, unsent, into the composer of a thread, as the composer does when its own send
 * fails. `makeId` marks the files anew, so none uploads by itself.
 */
export function returnToComposer<File extends { readonly id: string }>(
  composer: ComposerPort<File>,
  // The draft of a new chat is also passed here. Its project must not get into the key.
  { environmentId, threadId }: ScopedThreadRef,
  message: { readonly text: string; readonly files: ReadonlyArray<File> },
  makeId: () => string,
): ReadonlyArray<File> {
  const ref = { environmentId, threadId };
  const key = `${environmentId}:${threadId}`;
  const files = message.files.map((file) => ({ ...file, id: makeId() }));
  composer.cancelPendingSend(key);
  composer.restore(ref, key, message.text, files);
  composer.show(ref, key);
  return files;
}

/**
 * Where a message goes that did not leave. `panel`: its files are deleted, and the panel, or the
 * unsent text when that is closed, has the text. Removing a machine deletes the drafts of its
 * threads, so nothing goes back there.
 */
export function placeAfterFailure(state: {
  readonly isMachineRemoved: boolean;
  readonly isNewThread: boolean;
  readonly isPanelOpen: boolean;
}): "panel" | "composer" {
  if (state.isMachineRemoved) return "panel";
  return state.isNewThread && state.isPanelOpen ? "panel" : "composer";
}
