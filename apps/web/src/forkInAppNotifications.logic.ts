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
  readonly at: number;
  readonly content: Content;
  /** Null while the open tab mutes it. */
  toast: ShownToast | null;
  isEnded: boolean;
}

/** Fork: the in-app thread notifications of this window, shown or waiting for another tab. */
export function createThreadNotificationList<Content>(host: {
  readonly newId: () => string;
  /** Whether the open tab mutes the thread. */
  readonly isMuted: (content: Content) => boolean;
  /** Whether a notification that waited since `at` still tells the user something. */
  readonly isNews: (content: Content, at: number) => boolean;
  /** Returns the id of the toast. */
  readonly show: (notification: ThreadNotification<Content>, toast: ShownToast) => string;
  readonly update: (notification: ThreadNotification<Content>, toast: ShownToast) => void;
  readonly hide: (toastId: string) => void;
  readonly onEnd: (content: Content) => void;
}) {
  const all = new Set<ThreadNotification<Content>>();
  const end = (notification: ThreadNotification<Content>) => {
    if (notification.isEnded) return;
    notification.isEnded = true;
    all.delete(notification);
    host.onEnd(notification.content);
  };
  const show = (notification: ThreadNotification<Content>) => {
    const toast: ShownToast = { id: "" };
    notification.toast = toast;
    toast.id = host.show(notification, toast);
  };
  const close = (notification: ThreadNotification<Content>) => {
    end(notification);
    if (notification.toast !== null) host.hide(notification.toast.id);
  };
  return {
    add(threadKey: string, content: Content, at: number): string {
      // Of a thread that waits, only the last news counts.
      for (const other of all)
        if (other.toast === null && other.threadKey === threadKey) end(other);
      const notification = {
        id: host.newId(),
        threadKey,
        at,
        content,
        toast: null,
        isEnded: false,
      };
      all.add(notification);
      if (!host.isMuted(content)) show(notification);
      return notification.id;
    },
    /** Shows, hides or updates each toast for the open tab. */
    sync(): void {
      for (const notification of all) {
        const { content, toast } = notification;
        if (host.isMuted(content)) {
          notification.toast = null;
          if (toast !== null) host.hide(toast.id);
        } else if (toast !== null) host.update(notification, toast);
        else if (host.isNews(content, notification.at)) show(notification);
        else end(notification);
      }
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
    closeThread(threadKey: string): void {
      for (const notification of all) if (notification.threadKey === threadKey) close(notification);
    },
  };
}
