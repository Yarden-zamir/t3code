import type { WebContents } from "electron";

import { MENU_ACTION_CHANNEL } from "../ipc/channels.ts";

/** The app answers this action in `readingController.ts`, only while an inline page has the focus. */
const LEAVE_PAGE_ACTION = "leave-inline-page";

/**
 * Fork: Shift+Escape and F6 leave an inline HTML page also when the page hangs or keeps its keys.
 * The main process sees each key before any page does. The key goes on as usual: Electron does not
 * say reliably whether a page inside the app has the focus.
 */
export function leaveInlinePageOnKey(app: WebContents, contents: WebContents) {
  contents.on("before-input-event", (_event, input) => {
    if (input.type !== "keyDown" || input.isAutoRepeat || app.isDestroyed()) return;
    if (input.key === "F6" || (input.key === "Escape" && input.shift)) {
      app.send(MENU_ACTION_CHANNEL, LEAVE_PAGE_ACTION);
    }
  });
}
