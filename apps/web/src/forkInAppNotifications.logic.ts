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
  /** Counts up, so the newest toast has the highest one. */
  readonly order: number;
}

/** Fork: a notification outlives its toast. A tab that mutes other tabs takes only the toast. */
export interface ThreadNotification<Content> {
  readonly id: string;
  readonly threadKey: string;
  readonly content: Content;
  /** Null while it waits: the open tab mutes it, or enough newer toasts show. */
  toast: ShownToast | null;
  isEnded: boolean;
}

/** The toast manager covers the toasts after this many, but their time still runs. */
const MAX_SHOWN = 3;

/**
 * Fork: the in-app thread notifications of this window, shown or waiting. `View` is what the host
 * knows of the tabs and threads, read once for each change.
 */
export function createThreadNotificationList<Content, View>(host: {
  readonly newId: () => string;
  readonly look: () => View;
  /** Whether the open tab mutes the thread. */
  readonly isMuted: (content: Content, view: View) => boolean;
  /**
   * Whether a notification that waited still tells the user something. It also reads what the
   * thread asks now. Null when that cannot be read, so the notification goes on waiting.
   */
  readonly isNews: (content: Content, view: View) => boolean | null;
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
  /** Newer news of the thread takes the place of older news that nobody saw. */
  readonly replace: (older: Content, newer: Content) => void;
  readonly onEnd: (content: Content) => void;
  /** The notification with the newest toast, after each change. Null while none shows. */
  readonly onNewest: (notification: ThreadNotification<Content> | null) => void;
}) {
  const all = new Set<ThreadNotification<Content>>();
  let order = 0;
  const tellNewest = () => {
    let newest: ThreadNotification<Content> | null = null;
    for (const notification of all)
      if (notification.toast && notification.toast.order > (newest?.toast?.order ?? 0))
        newest = notification;
    host.onNewest(newest);
  };
  const end = (notification: ThreadNotification<Content>) => {
    if (notification.isEnded) return;
    notification.isEnded = true;
    all.delete(notification);
    host.onEnd(notification.content);
    tellNewest();
    // A toast that goes makes room for one that waits.
    if (notification.toast === null) return;
    for (const other of all) if (other.toast === null) return queueMicrotask(sync);
  };
  const show = (notification: ThreadNotification<Content>, view: View) => {
    const toast: ShownToast = { id: "", order: (order += 1) };
    notification.toast = toast;
    toast.id = host.show(notification, toast, view);
    tellNewest();
  };
  const close = (notification: ThreadNotification<Content>) => {
    end(notification);
    if (notification.toast !== null) host.hide(notification.toast.id);
  };
  const replace = (
    older: ThreadNotification<Content>,
    newer: Pick<ThreadNotification<Content>, "content">,
  ) => {
    host.replace(older.content, newer.content);
    end(older);
  };
  /** The notification waits for the next chance. Of a thread that waits, only the last news counts. */
  const takeToast = (notification: ThreadNotification<Content>) => {
    const { toast } = notification;
    notification.toast = null;
    if (toast !== null) host.hide(toast.id);
    let isOlder = true;
    for (const other of all) {
      if (other === notification) isOlder = false;
      else if (other.threadKey !== notification.threadKey) continue;
      else if (!isOlder) return replace(notification, other);
      else if (other.toast === null) replace(other, notification);
    }
  };
  /** Shows, hides or updates each toast for the open tab. */
  function sync(): void {
    if (all.size === 0) return;
    const view = host.look();
    const waiting: ThreadNotification<Content>[] = [];
    let shown = 0;
    for (const notification of all) {
      const { content, toast } = notification;
      if (host.isMuted(content, view)) {
        if (toast !== null) takeToast(notification);
      } else if (toast === null) waiting.push(notification);
      else {
        shown += 1;
        host.update(notification, toast, view);
      }
    }
    tellNewest();
    for (const notification of waiting) {
      if (shown >= MAX_SHOWN) return;
      const isNews = host.isNews(notification.content, view);
      if (isNews === false) end(notification);
      else if (isNews) {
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
        if (other.toast === null && other.threadKey === threadKey) replace(other, { content });
      const notification: ThreadNotification<Content> = {
        id: host.newId(),
        threadKey,
        content,
        toast: null,
        isEnded: false,
      };
      all.add(notification);
      if (host.isMuted(content, view)) return notification.id;
      const shown = [...all].filter((other) => other.toast !== null);
      // The oldest one gives its place up, and shows again when a toast goes.
      if (shown.length >= MAX_SHOWN) takeToast(shown[0]!);
      show(notification, view);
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
      tellNewest();
      return () => {
        if (!isCurrent()) return;
        all.delete(notification);
        tellNewest();
      };
    },
    close(id: string): void {
      for (const notification of all) if (notification.id === id) close(notification);
    },
    closeWhere(shouldClose: (content: Content) => boolean): void {
      // Together, so that no waiting one takes the place of a closed one and then closes too.
      const closing = [...all].filter(({ content }) => shouldClose(content));
      for (const notification of closing) close(notification);
    },
    /** The user opened the thread, so nothing of it has to wait. */
    threadOpened(threadKey: string, closesToasts: boolean): void {
      for (const notification of all)
        if (notification.threadKey === threadKey && (closesToasts || notification.toast === null))
          close(notification);
    },
  };
}
