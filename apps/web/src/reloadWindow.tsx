import { getMessages, msg } from "gt-react";

import { requestConfirmDialog } from "./confirmDialog";
import { UNSAVED_CONTENT } from "./unsavedContent";
import { unsavedContent } from "./windowContent";

/** Fork: a reload that a person asks for. It names what it would lose, and waits for a yes. */
export async function reloadWindow(reload = () => window.location.reload()) {
  const held = unsavedContent();
  if (held.length > 0) {
    const m = await getMessages();
    const confirmed = await requestConfirmDialog(m(msg("Reload and lose what is not saved?")), {
      variant: "destructive",
      details: (
        <ul className="list-disc ps-4 text-sm">
          {held.map((label) => (
            <li key={label}>{m(UNSAVED_CONTENT[label])}</li>
          ))}
        </ul>
      ),
    });
    if (confirmed !== true) return;
  }
  reload();
}
