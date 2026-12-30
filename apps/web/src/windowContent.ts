/** Fork: the windows of this app and what a restart of them would lose, with `unsavedContent.ts`. */
import { useThreadPopoutStore } from "./threadPopoutStore";
import { heldContentLabels, type UnsavedLabel } from "./unsavedContent";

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
export function unsavedContent(): UnsavedLabel[] {
  const labels = heldContentLabels();
  if (hasOpenForm()) labels.push("text in an open form");
  return [...new Set(labels)];
}
