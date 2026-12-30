/** Fork: the clicks that `public/sw.js` hands to this window. */
import { isElectron } from "./env";

const NOTIFICATION_CLICK = "t3code:notification-click";
const OPEN_URL = "t3code:open-url";
const CAN_OPEN = "t3code:can-open";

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

function onWorkerMessage(event: MessageEvent<unknown>): void {
  const message = event.data;
  if (typeof message !== "object" || message === null || !("type" in message)) return;
  // The worker gives a click only to a window that says yes.
  if (message.type === CAN_OPEN) return event.ports[0]?.postMessage(openPath !== null);
  if (message.type !== OPEN_URL && message.type !== NOTIFICATION_CLICK) return;
  if (message.type === NOTIFICATION_CLICK && "tag" in message && typeof message.tag === "string") {
    const action = clickActions.get(message.tag);
    clickActions.delete(message.tag);
    if (action) return action();
  }
  if (!("url" in message) || typeof message.url !== "string") return;
  const path = ownPath(message.url);
  if (path !== null) openPath?.(path);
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
