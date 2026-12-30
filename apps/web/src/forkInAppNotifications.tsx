import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { T, Var } from "gt-react";
import { useEffect } from "react";

import { SidebarTabIcon } from "./components/AppIcon";
import { type ThreadToastData, toastManager } from "./components/ui/toast";
import {
  createThreadNotificationList,
  type InAppNotificationKind,
  inAppNotificationTimeout,
  type ShownToast,
  type ThreadNotification,
} from "./forkInAppNotifications.logic";
import {
  type NotificationTabs,
  observeNotificationTabs,
  readNotificationTabs,
} from "./forkNotificationTabs";
import { getClientSettings } from "./hooks/useSettings";
import { randomUUID } from "./lib/utils";
import { makeThreadNext, readUpNext, useUpNextStore } from "./upNext/upNextStore";

type ToastOptions = Parameters<typeof toastManager.add>[0];

interface Content {
  readonly thread: ScopedThreadRef;
  readonly kind: InAppNotificationKind;
  readonly options: ToastOptions;
  /** The last visit of the thread when the notification came. */
  readonly visitedAt: string | null | undefined;
  /** Whether what the notification tells still holds. Another device can answer a question. */
  readonly isPending: () => boolean;
  /** What the toast shows besides its options, to update it only on a change. */
  shown: string;
}
type Notification = ThreadNotification<Content>;

/** Null when the settings turn the notification off. */
function timeoutOf(kind: InAppNotificationKind): number | null {
  const settings = getClientSettings();
  return settings.inAppNotificationsEnabled ? inAppNotificationTimeout(kind, settings) : null;
}

const notifications = createThreadNotificationList<Content, NotificationTabs>({
  newId: randomUUID,
  look: readNotificationTabs,
  isMuted: ({ thread }, tabs) => tabs.otherTabOf(thread)?.isMuted === true,
  // It can have waited for long, so the user may know by now.
  isNews: ({ thread, kind, visitedAt, isPending }, tabs) => {
    const visit = tabs.visitOf(thread);
    const isUnseen = visit !== undefined && visit === (visitedAt ?? null);
    return isUnseen && !tabs.isOpen(thread) && isPending() && timeoutOf(kind) !== null;
  },
  show: (notification, toast, tabs): string => {
    const { shown, ...parts } = toastParts(notification, toast, tabs);
    notification.content.shown = shown;
    const onClose = (): void => notifications.toastClosed(notification, toast);
    return toastManager.add({
      ...notification.content.options,
      ...parts,
      timeout: timeoutOf(notification.content.kind) ?? undefined,
      onClose,
      onRemove: onClose,
    });
  },
  update: (notification, toast, tabs) => {
    const { shown, ...parts } = toastParts(notification, toast, tabs);
    if (shown === notification.content.shown) return;
    notification.content.shown = shown;
    toastManager.update(toast.id, parts);
  },
  hide: (toastId) => toastManager.close(toastId),
  onEnd: ({ options }) => options.onRemove?.(),
});

// Spread, because the props type of the toast knows no data attributes. See `observeUpNextInput`.
const PICK_ATTRIBUTE = { "data-up-next-pick": "" };

/** Which tab the thread is in, and "Make this next" while the thread can be next. */
function toastParts(notification: Notification, toast: ShownToast, tabs: NotificationTabs) {
  const { id, threadKey, content } = notification;
  const { options, thread } = content;
  const tab = tabs.otherTabOf(thread);
  const offersNext = readUpNext()?.canQueue(threadKey) ?? false;
  const leadingIcon = (
    <>
      {options.data?.leadingIcon}
      <ThreadToastLink notification={notification} toast={toast} />
    </>
  );
  const data: ThreadToastData = offersNext
    ? {
        ...options.data,
        leadingIcon,
        actionLayout: "stacked-end",
        secondaryActionProps: {
          ...PICK_ATTRIBUTE,
          children: <T>Make this next</T>,
          onClick: () => {
            if (makeThreadNext(threadKey)) closeThreadToast(id);
          },
        },
      }
    : { ...options.data, leadingIcon };
  const description =
    tab === null ? (
      options.description
    ) : (
      <>
        {options.description}
        <span
          data-notification-tab=""
          className="mt-0.5 flex min-w-0 items-center gap-1 text-xs text-muted-foreground"
        >
          <SidebarTabIcon icon={tab.icon} className="size-3 shrink-0" />
          <span className="truncate">
            <T>
              In tab <Var name="tab">{tab.name}</Var>
            </T>
          </span>
        </span>
      </>
    );
  return { shown: JSON.stringify([offersNext, tab?.name, tab?.icon]), data, description };
}

/** Lives in the toast, so the notification goes with it when the provider drops its toasts. */
function ThreadToastLink(props: {
  readonly notification: Notification;
  readonly toast: ShownToast;
}) {
  const { notification, toast } = props;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- forgets a notification whose toast left the page without a close
  useEffect(() => notifications.toastMounted(notification, toast), [notification, toast]);
  return null;
}

let stopObserving: (() => void) | null = null;
/** Only while there are notifications, because the threads change often. */
function observe(): void {
  if (stopObserving !== null) return;
  const sync = () => {
    if (!notifications.isEmpty()) return notifications.sync();
    stopObserving?.();
    stopObserving = null;
  };
  const stops = [
    observeNotificationTabs(sync),
    // A toast can arrive before the sidebar row of its thread.
    useUpNextStore.subscribe(sync),
  ];
  stopObserving = () => {
    for (const stop of stops) stop();
  };
}

/**
 * Fork: takes the place of `toastManager` for the in-app notifications of a thread, and applies
 * their settings. While the open tab mutes the tab of the thread, a notification waits without a
 * toast. The id is for `closeThreadToast`.
 */
export const threadToasts = (
  thread: ScopedThreadRef,
  kind: "completion" | "input",
  isPending: () => boolean,
) => ({
  add(options: ToastOptions): string {
    const inAppKind = kind === "input" ? "attention" : kind;
    if (timeoutOf(inAppKind) === null) {
      // The caller learns of the end, like after a toast.
      queueMicrotask(() => options.onRemove?.());
      return randomUUID();
    }
    const tabs = readNotificationTabs();
    const visitedAt = tabs.visitOf(thread);
    const content: Content = { thread, kind: inAppKind, options, visitedAt, isPending, shown: "" };
    const id = notifications.add(scopedThreadKey(thread), content, tabs);
    observe();
    return id;
  },
});

/** Closes one in-app notification, also while it waits. */
export const closeThreadToast = (id: string): void => notifications.close(id);

/** Closes the in-app notifications of agent and terminal threads by `threadKey`, also waiting ones. */
export const closeThreadToastsWhere = (shouldClose: (key: string) => boolean): void =>
  notifications.closeWhere(({ thread }) => shouldClose(threadKey(thread)));

/**
 * Fork: the user opened a thread. What waits of it goes, and with `inAppNotificationClosesOnOpen`
 * on its toasts too, once, also when several route listeners ask. Returns whether the setting is on.
 */
export function closeThreadToasts(environmentId: EnvironmentId, threadId: ThreadId): boolean {
  const closesToasts = getClientSettings().inAppNotificationClosesOnOpen;
  notifications.threadOpened(scopedThreadKey({ environmentId, threadId }), closesToasts);
  return closesToasts;
}
