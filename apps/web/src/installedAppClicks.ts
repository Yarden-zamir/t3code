/** Fork: the clicks that `public/sw.js` hands to this window. It loads early and alone, so that no click is lost. */
import { isElectron } from "./env";

const NOTIFICATION_CLICK = "t3code:notification-click";
const OPEN_URL = "t3code:open-url";

// Click actions of worker notifications, by tag. A tag is one thread or one guide run, so a newer
// notification replaces the older action and the map stays as small as the thread list.
const clickActions = new Map<string, () => void>();

/** What a click on the notification with this tag does, while this page is open. */
export const setNotificationClickAction = (tag: string, onClick: () => void): void =>
  void clickActions.set(tag, onClick);

// The worker sends each click to one window. A click can come before the app is ready to open a path.
let openPath: ((url: string) => void) | null = null;
let waitingPath: string | null = null;

function onWorkerMessage(event: MessageEvent<unknown>): void {
  const message = event.data;
  if (typeof message !== "object" || message === null || !("type" in message)) return;
  if (message.type !== OPEN_URL && message.type !== NOTIFICATION_CLICK) return;
  if (message.type === NOTIFICATION_CLICK && "tag" in message && typeof message.tag === "string") {
    const action = clickActions.get(message.tag);
    clickActions.delete(message.tag);
    if (action) return action();
  }
  if (!("url" in message) || typeof message.url !== "string" || !message.url.startsWith("/")) {
    return;
  }
  if (openPath) openPath(message.url);
  else waitingPath = message.url;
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
  if (waitingPath !== null) openUrl(waitingPath);
  waitingPath = null;
  return () => {
    if (openPath === openUrl) openPath = null;
  };
}
