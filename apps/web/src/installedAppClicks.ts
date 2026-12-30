/** Fork: the clicks that `public/sw.js` hands to this window. */
import { isElectron } from "./env";

const NOTIFICATION_CLICK = "t3code:notification-click";
const OPEN_URL = "t3code:open-url";

// Click actions of worker notifications, by tag. A tag is one thread or one guide run, so a newer
// notification replaces the older action and the map stays as small as the thread list.
const clickActions = new Map<string, () => void>();

/** What a click on the notification with this tag does, while this page is open. */
export const setNotificationClickAction = (tag: string, onClick: () => void): void =>
  void clickActions.set(tag, onClick);

let openPath: ((url: string) => void) | null = null;

/** The path of an address of this app, or null. Two slashes would lead to another server. */
function ownPath(url: string): string | null {
  const target = new URL(url, window.location.origin);
  return target.origin === window.location.origin
    ? target.pathname + target.search + target.hash
    : null;
}

/** Starts the navigation of a click. False when this page cannot, so that another window gets it. */
function openClicked(message: object): boolean {
  if ("tag" in message && typeof message.tag === "string" && "type" in message) {
    const action = message.type === NOTIFICATION_CLICK ? clickActions.get(message.tag) : undefined;
    if (action) {
      clickActions.delete(message.tag);
      action();
      return true;
    }
  }
  const path = "url" in message && typeof message.url === "string" ? ownPath(message.url) : null;
  if (path === null || openPath === null) return false;
  openPath(path);
  return true;
}

function onWorkerMessage(event: MessageEvent<unknown>): void {
  const message = event.data;
  if (typeof message !== "object" || message === null || !("type" in message)) return;
  if (message.type !== OPEN_URL && message.type !== NOTIFICATION_CLICK) return;
  // After this time the worker gave the click to another window.
  if ("until" in message && typeof message.until === "number" && Date.now() >= message.until)
    return;
  const isOpening = openClicked(message);
  // An older worker sends no port and waits for no answer.
  event.ports[0]?.postMessage(isOpening);
}
if (!isElectron && "serviceWorker" in navigator) {
  navigator.serviceWorker.addEventListener("message", onWorkerMessage);
}

/**
 * Opens the path of a clicked notification that has no click action in this page, with `openUrl`.
 * Returns the cleanup.
 */
export function listenForInstalledAppNotificationClicks(
  openUrl: (url: string) => void,
): () => void {
  openPath = openUrl;
  return () => {
    if (openPath === openUrl) openPath = null;
  };
}
