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

/** Fork: a notification outlives its toast. A tab that mutes other tabs takes only the toast. */
export interface ThreadNotification<Content> {
  readonly id: string;
  readonly threadKey: string;
  readonly at: number;
  readonly content: Content;
  /** Null while the open tab mutes it. */
  toastId: string | null;
  isEnded: boolean;
}

/** Fork: the in-app thread notifications of this window, shown or waiting for another tab. */
export function createThreadNotificationList<Content>(host: {
  readonly newId: () => string;
  /** Whether the open tab mutes the thread. */
  readonly isMuted: (content: Content) => boolean;
  /** Whether a notification that waited since `at` still tells the user something. */
  readonly isNews: (content: Content, at: number) => boolean;
  readonly show: (notification: ThreadNotification<Content>, toastId: string) => void;
  readonly update: (notification: ThreadNotification<Content>, toastId: string) => void;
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
    const toastId = host.newId();
    notification.toastId = toastId;
    host.show(notification, toastId);
  };
  const close = (notification: ThreadNotification<Content>) => {
    end(notification);
    if (notification.toastId !== null) host.hide(notification.toastId);
  };
  return {
    add(threadKey: string, content: Content, at: number): string {
      // Of a thread that waits, only the last news counts.
      for (const other of all)
        if (other.toastId === null && other.threadKey === threadKey) end(other);
      const notification = {
        id: host.newId(),
        threadKey,
        at,
        content,
        toastId: null,
        isEnded: false,
      };
      all.add(notification);
      if (!host.isMuted(content)) show(notification);
      return notification.id;
    },
    /** Shows, hides or updates each toast for the open tab. */
    sync(): void {
      for (const notification of all) {
        const { content, toastId } = notification;
        if (host.isMuted(content)) {
          notification.toastId = null;
          if (toastId !== null) host.hide(toastId);
        } else if (toastId !== null) host.update(notification, toastId);
        else if (host.isNews(content, notification.at)) show(notification);
        else end(notification);
      }
    },
    /** A toast is gone. It ends its notification, unless a muting tab took it. */
    toastClosed(notification: ThreadNotification<Content>, toastId: string): void {
      if (notification.toastId === toastId) end(notification);
    },
    /** The toast is in the page. Its cleanup runs when the provider drops the toast without a close. */
    toastMounted(notification: ThreadNotification<Content>, toastId: string): () => void {
      const isCurrent = () => notification.toastId === toastId && !notification.isEnded;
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
