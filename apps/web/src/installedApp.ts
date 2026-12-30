/**
 * Fork: the installed web app, behind the `installedAppEnabled` client setting. It registers
 * `public/sw.js`, shows notifications through the worker where the page cannot, and puts the
 * notification count on the app icon. The desktop app has its own notifications and dock badge.
 */
import { isElectron } from "./env";
import { getClientSettings } from "./hooks/useSettings";

const SERVICE_WORKER_URL = "/sw.js";
const NOTIFICATION_CLICK = "t3code:notification-click";
const OPEN_URL = "t3code:open-url";

function supported(): boolean {
  return !isElectron && "serviceWorker" in navigator;
}

/** Registers the worker while the setting is on, and removes it when the setting goes off. */
export async function syncInstalledAppServiceWorker(enabled: boolean): Promise<void> {
  if (!supported()) return;
  if (enabled) {
    await navigator.serviceWorker.register(SERVICE_WORKER_URL);
    return;
  }
  const registration = await navigator.serviceWorker.getRegistration("/");
  await registration?.unregister();
  if ("clearAppBadge" in navigator) await navigator.clearAppBadge().catch(() => undefined);
}

/** The app icon shows the same count as the favicon badge. */
export function setInstalledAppBadge(count: number): void {
  if (!getClientSettings().installedAppEnabled || !("setAppBadge" in navigator)) return;
  // A browser tab without an installed app refuses the badge. Nothing depends on it.
  (count > 0 ? navigator.setAppBadge(count) : navigator.clearAppBadge()).catch(() => undefined);
}

// Click actions of worker notifications, by tag. A tag is one thread or one guide run, so a newer
// notification replaces the older action and the map stays as small as the thread list.
const clickActions = new Map<string, () => void>();

/**
 * Android Chrome and iOS refuse `new Notification()` and show notifications only through a
 * service worker. Returns the shown notification, or null when the worker is not active.
 */
export async function showInstalledAppNotification(
  title: string,
  options: { readonly body: string; readonly tag: string; readonly url: string },
  onClick: () => void,
): Promise<Notification | null> {
  if (!supported() || !getClientSettings().installedAppEnabled) return null;
  const registration = await navigator.serviceWorker.getRegistration("/");
  if (!registration?.active) return null;
  clickActions.set(options.tag, onClick);
  await registration.showNotification(title, {
    body: options.body,
    tag: options.tag,
    silent: true,
    // public/ also keeps icon-192.png and icon-512.png: an open app and a push worker from an older
    // build still ask for them.
    icon: "/icon-192x192.png",
    data: options.url,
  });
  const [shown] = await registration.getNotifications({ tag: options.tag });
  return shown ?? null;
}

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
if (supported()) navigator.serviceWorker.addEventListener("message", onWorkerMessage);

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
