/**
 * Fork: what this window holds only in memory, so that a restart nobody clicked can wait for it.
 * A component or store joins while it holds something that a reload loses.
 */
import { useEffect } from "react";

import { useThreadPopoutStore } from "./threadPopoutStore";

type Source = { readonly label: string; readonly holds: () => boolean };
const sources = new Set<Source>();

/** For a store: `holds` answers when somebody asks. Returns the way out. */
export function joinUnsavedContent(label: string, holds: () => boolean): () => void {
  const source = { label, holds };
  sources.add(source);
  return () => void sources.delete(source);
}

/** For a component: it holds `label` while `holds` is true. */
export function useUnsavedContent(label: string, holds: boolean): void {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a registry entry held until the content is gone.
  useEffect(() => (holds ? joinUnsavedContent(label, () => true) : undefined), [label, holds]);
}

/** This window and the thread windows it draws. */
export const windowDocuments = (): Document[] => [
  document,
  ...useThreadPopoutStore.getState().popouts.map((popout) => popout.window.document),
];

const TEXT_FIELD =
  "textarea, input:not([type=hidden], [type=checkbox], [type=radio], [type=range], [type=button])";

/** Forms keep their text in a dialog, and a person can be typing in a field that has not joined. */
const hasOpenForm = () =>
  windowDocuments().some((page) =>
    [...page.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(TEXT_FIELD)].some(
      (field) =>
        field.value !== "" &&
        // A closed panel can stay in the page.
        field.checkVisibility() &&
        (field === page.activeElement ||
          field.closest('[role="dialog"]:not([data-app-modal])') !== null),
    ),
  );

/** The labels of everything that a restart would lose now. */
export function unsavedContent(): string[] {
  const labels = [...sources].filter((source) => source.holds()).map((source) => source.label);
  if (hasOpenForm()) labels.push("text in an open form");
  return [...new Set(labels)];
}
