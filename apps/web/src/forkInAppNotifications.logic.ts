import type { ClientSettings } from "@t3tools/contracts/settings";

/** Fork: what an in-app thread notification tells. `attention` covers input, approval and failure. */
export type InAppNotificationKind = "completion" | "attention";

type InAppNotificationSettings = Pick<
  ClientSettings,
  "inAppNotificationSeconds" | "inAppNotificationCompletions" | "inAppNotificationAttentionStays"
>;

/** Fork: the toast `timeout` of an in-app thread notification, or null when it does not show. */
export function inAppNotificationTimeout(
  kind: InAppNotificationKind,
  settings: InAppNotificationSettings,
): number | null {
  if (kind === "completion" && !settings.inAppNotificationCompletions) return null;
  if (kind === "attention" && settings.inAppNotificationAttentionStays) return 0;
  return settings.inAppNotificationSeconds * 1000;
}

/** A toast on the screen. The toast manager gives it its id. */
export interface ShownToast {
  id: string;
}

/** Fork: a notification outlives its toast. A tab that mutes other tabs takes only the toast. */
export interface ThreadNotification<Content> {
  readonly id: string;
  readonly threadKey: string;
  readonly content: Content;
  /** Null while it waits: the open tab mutes it, or enough other toasts show. */
  toast: ShownToast | null;
  isEnded: boolean;
}

/** The toast manager hides more toasts than this, but their time still runs. */
const MAX_SHOWN_AFTER_WAIT = 3;

/**
 * Fork: the in-app thread notifications of this window, shown or waiting. `View` is what the host
 * knows of the tabs and threads, read once for each change.
 */
export function createThreadNotificationList<Content, View>(host: {
  readonly newId: () => string;
  readonly look: () => View;
  /** Whether the open tab mutes the thread. */
  readonly isMuted: (content: Content, view: View) => boolean;
  /** Whether a notification that waited still tells the user something. */
  readonly isNews: (content: Content, view: View) => boolean;
  /** Returns the id of the toast. */
  readonly show: (
    notification: ThreadNotification<Content>,
    toast: ShownToast,
    view: View,
  ) => string;
  readonly update: (
    notification: ThreadNotification<Content>,
    toast: ShownToast,
    view: View,
  ) => void;
  readonly hide: (toastId: string) => void;
  readonly onEnd: (content: Content) => void;
}) {
  const all = new Set<ThreadNotification<Content>>();
  const end = (notification: ThreadNotification<Content>) => {
    if (notification.isEnded) return;
    notification.isEnded = true;
    all.delete(notification);
    host.onEnd(notification.content);
    // A toast that goes makes room for one that waits.
    if (notification.toast === null) return;
    for (const other of all) if (other.toast === null) return queueMicrotask(sync);
  };
  const show = (notification: ThreadNotification<Content>, view: View) => {
    const toast: ShownToast = { id: "" };
    notification.toast = toast;
    toast.id = host.show(notification, toast, view);
  };
  const close = (notification: ThreadNotification<Content>) => {
    end(notification);
    if (notification.toast !== null) host.hide(notification.toast.id);
  };
  /** Shows, hides or updates each toast for the open tab. */
  function sync(): void {
    if (all.size === 0) return;
    const view = host.look();
    const last = new Map<string, ThreadNotification<Content>>();
    let shown = 0;
    for (const notification of all) {
      last.set(notification.threadKey, notification);
      if (notification.toast !== null) shown += 1;
    }
    for (const notification of all) {
      const { content, toast } = notification;
      if (host.isMuted(content, view)) {
        // Of a thread that waits, only the last news counts.
        if (last.get(notification.threadKey) !== notification) end(notification);
        notification.toast = null;
        if (toast === null) continue;
        shown -= 1;
        host.hide(toast.id);
      } else if (toast !== null) host.update(notification, toast, view);
      else if (!host.isNews(content, view)) end(notification);
      else if (shown < MAX_SHOWN_AFTER_WAIT) {
        shown += 1;
        show(notification, view);
      }
    }
  }
  return {
    sync,
    isEmpty: () => all.size === 0,
    add(threadKey: string, content: Content, view: View): string {
      for (const other of all)
        if (other.toast === null && other.threadKey === threadKey) end(other);
      const notification: ThreadNotification<Content> = {
        id: host.newId(),
        threadKey,
        content,
        toast: null,
        isEnded: false,
      };
      all.add(notification);
      if (!host.isMuted(content, view)) show(notification, view);
      return notification.id;
    },
    /** A toast is gone. It ends its notification, unless a muting tab took it. */
    toastClosed(notification: ThreadNotification<Content>, toast: ShownToast): void {
      if (notification.toast === toast) end(notification);
    },
    /** The toast is in the page. Its cleanup runs when the provider drops the toast without a close. */
    toastMounted(notification: ThreadNotification<Content>, toast: ShownToast): () => void {
      const isCurrent = () => notification.toast === toast && !notification.isEnded;
      if (isCurrent()) all.add(notification);
      return () => {
        if (isCurrent()) all.delete(notification);
      };
    },
    close(id: string): void {
      for (const notification of all) if (notification.id === id) close(notification);
    },
    /** The user opened the thread, so nothing of it has to wait. */
    threadOpened(threadKey: string, closesToasts: boolean): void {
      for (const notification of all)
        if (notification.threadKey === threadKey && (closesToasts || notification.toast === null))
          close(notification);
    },
  };
}
