import { getMessages, msg } from "gt-react";

import { requestConfirmDialog } from "./confirmDialog";
import { UNSAVED_CONTENT } from "./unsavedContent";
import { unsavedContent } from "./windowContent";

/**
 * Fork: call before anything that a person starts and that closes or reloads this window. It names
 * what would be lost and waits for a yes. True when nothing is unsaved.
 */
export async function mayLoseUnsavedContent(): Promise<boolean> {
  const held = unsavedContent();
  if (held.length === 0) return true;
  const m = await getMessages();
  const confirmed = await requestConfirmDialog(m(msg("Continue and lose what is not saved?")), {
    variant: "destructive",
    details: (
      <ul className="list-disc ps-4 text-sm">
        {held.map((label) => (
          <li key={label}>{m(UNSAVED_CONTENT[label])}</li>
        ))}
      </ul>
    ),
  });
  return confirmed === true;
}

export async function reloadWindow(reload = () => window.location.reload()) {
  if (await mayLoseUnsavedContent()) reload();
}
