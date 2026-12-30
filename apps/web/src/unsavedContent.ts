/**
 * Fork: what this window holds only in memory, so that a restart nobody clicked can wait for it.
 * A component or store joins while it holds something that a reload loses. Stores load this file, so
 * it imports no window code; `windowContent.ts` answers what a restart would lose.
 */
import { msg } from "gt-react";
import { useEffect } from "react";

/** Each kind of content, with its name for a person. */
export const UNSAVED_CONTENT = {
  "an answer to a question": msg("An answer to a question"),
  "an attachment that is not stored": msg("An attachment that is not stored"),
  "a message that could not be stored": msg("A message that could not be stored"),
  "a dictation": msg("A dictation"),
  "a commit message": msg("A commit message"),
  "a text that you edit": msg("A text that you edit"),
  "a review comment": msg("A review comment"),
  "a message that is on its way": msg("A message that is on its way"),
  "an image that is not ready": msg("An image that is not ready"),
  "a comment on a quote": msg("A comment on a quote"),
  "an answer to a workflow": msg("An answer to a workflow"),
  "an issue title": msg("An issue title"),
  "a comment on a file": msg("A comment on a file"),
  "a file that is not saved, or a save conflict": msg(
    "A file that is not saved, or a save conflict",
  ),
  "an issue comment": msg("An issue comment"),
  "text in an open form": msg("Text in an open form"),
} as const;
export type UnsavedLabel = keyof typeof UNSAVED_CONTENT;

type Source = { readonly label: UnsavedLabel; readonly holds: () => boolean };
const sources = new Set<Source>();

/** For a store: `holds` answers when somebody asks. Returns the way out. */
export function joinUnsavedContent(label: UnsavedLabel, holds: () => boolean): () => void {
  const source = { label, holds };
  sources.add(source);
  return () => void sources.delete(source);
}

/** For a component: it holds `label` while `holds` is true. */
export function useUnsavedContent(label: UnsavedLabel, holds: boolean): void {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a registry entry held until the content is gone.
  useEffect(() => (holds ? joinUnsavedContent(label, () => true) : undefined), [label, holds]);
}

/** The labels of everything that joined and holds content now. */
export const heldContentLabels = (): UnsavedLabel[] =>
  [...sources].filter((source) => source.holds()).map((source) => source.label);
