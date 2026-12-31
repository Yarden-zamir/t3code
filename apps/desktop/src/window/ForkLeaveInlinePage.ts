import type * as Electron from "electron";

import { MENU_ACTION_CHANNEL } from "../ipc/channels.ts";

/** The app answers this action in `enteredPage.ts`. */
const LEAVE_PAGE_ACTION = "leave-inline-page";

let stopListening = () => {};

/**
 * Fork: Shift+Escape and F6 leave an inline HTML page also when the page hangs or keeps its keys.
 * The main process sees each key before any page does. It listens only while the app says that a
 * person entered a page with the keyboard. `contents` is the window with that page, or nothing.
 */
export function listenForPageLeave(
  app: Pick<Electron.WebContents, "on" | "off" | "send" | "isDestroyed"> | undefined,
  contents: Pick<Electron.WebContents, "on" | "off"> | undefined,
) {
  stopListening();
  if (!app || !contents) return;
  const onInput = (_event: Electron.Event, input: Electron.Input) => {
    if (input.type !== "keyDown" || input.isAutoRepeat || app.isDestroyed()) return;
    if (input.key === "F6" || (input.key === "Escape" && input.shift)) {
      app.send(MENU_ACTION_CHANNEL, LEAVE_PAGE_ACTION);
    }
  };
  contents.on("before-input-event", onInput);
  const stop = () => {
    stopListening = () => {};
    contents.off("before-input-event", onInput);
    app.off("did-navigate", stop);
  };
  // A reload of the app forgets the page without a word.
  app.on("did-navigate", stop);
  stopListening = stop;
}
