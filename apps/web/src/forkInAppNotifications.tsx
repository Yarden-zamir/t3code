import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { T, Var } from "gt-react";
import { useEffect } from "react";

import type { ThreadNotificationObservation } from "./components/ThreadNotificationCoordinator.logic";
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
  withoutSound,
} from "./forkNotificationTabs";
import { NotificationButton, showKeysOn } from "./forkNotificationKeys";
import { getClientSettings } from "./hooks/useSettings";
import { isComing, newsOf } from "./forkThreadAttention";
import { randomUUID } from "./lib/utils";
import { makeThreadNext, readUpNext, useUpNextStore } from "./upNext/upNextStore";

type ToastOptions = Parameters<typeof toastManager.add>[0];

interface Content {
  readonly thread: ScopedThreadRef;
  id: string;
  kind: InAppNotificationKind;
  options: ToastOptions;
  /** The last visit of the thread when the notification came. */
  readonly visitedAt: string | null | undefined;
  /**
   * What the thread announced since the user last saw news of it. A notification that waited tells
   * only one of these, so nothing old comes back and nothing shows before its own announcement.
   */
  readonly announced: Set<string>;
  readonly askAgain: AskAgain;
  /** What the toast shows besides its options, to update it only on a change. */
  shown: string;
  offersNext: boolean;
}
type Notification = ThreadNotification<Content>;

/**
 * Presents the thread again with what it asks now, and nothing when it asks nothing. "unknown" when
 * that cannot be read, for example without a connection.
 */
export type AskAgain = () => "unknown" | void;

/** While a waiting notification asks its thread again, `add` hands its toast over here. */
let reading: {
  readonly id: string;
  found: (Pick<Content, "kind" | "options"> & { readonly news: string }) | null;
} | null = null;

/** Reads what the thread asks now. Null when it cannot say, or while nobody looks at the window. */
function readAgain(content: Content): boolean | null {
  if (document.visibilityState !== "visible" || !document.hasFocus()) return null;
  const current: NonNullable<typeof reading> = { id: content.id, found: null };
  reading = current;
  try {
    if (withoutSound(content.askAgain) === "unknown") return null;
  } finally {
    reading = null;
  }
  if (current.found === null) return false;
  const { news } = current.found;
  // Without an announcement to come, it was open before the start or is old. The sidebar shows it.
  if (!content.announced.has(news)) return isComing(content.thread, news) ? null : false;
  content.kind = current.found.kind;
  content.options = current.found.options;
  return true;
}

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
  isNews: (content, tabs) => {
    if (!getClientSettings().inAppNotificationsEnabled) return false;
    const visit = tabs.visitOf(content.thread);
    const isSeen = visit !== undefined && visit !== (content.visitedAt ?? null);
    if (isSeen || tabs.isOpen(content.thread)) return false;
    const isAsking = readAgain(content);
    return isAsking && visit !== undefined && timeoutOf(content.kind) !== null;
  },
  show: (notification, toast, tabs): string => {
    const { shown, offersNext, ...parts } = toastParts(notification, toast, tabs);
    Object.assign(notification.content, { shown, offersNext });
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
    const { shown, offersNext, ...parts } = toastParts(notification, toast, tabs);
    if (shown === notification.content.shown) return;
    Object.assign(notification.content, { shown, offersNext });
    toastManager.update(toast.id, parts);
  },
  hide: (toastId) => toastManager.close(toastId),
  replace: (older, newer) => {
    for (const news of older.announced) newer.announced.add(news);
  },
  onEnd: () => {},
  onNewest: (notification) =>
    showKeysOn(
      notification && { id: notification.id, offersNext: notification.content.offersNext },
    ),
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
  // Spread like `PICK_ATTRIBUTE`: the button of the toast also takes `render`.
  const makeNextButton = {
    render: <NotificationButton command="notification.makeNext" notificationId={id} />,
  };
  const common: ThreadToastData = {
    ...options.data,
    leadingIcon,
    // A button with its key leaves too little room beside the text.
    actionLayout: "stacked-end",
    actionRender: <NotificationButton command="notification.open" notificationId={id} />,
  };
  const data: ThreadToastData = offersNext
    ? {
        ...common,
        secondaryActionProps: {
          ...PICK_ATTRIBUTE,
          ...makeNextButton,
          children: <T>Make this next</T>,
          onClick: () => {
            if (makeThreadNext(threadKey)) closeThreadToast(id);
          },
        },
      }
    : common;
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
  return {
    shown: JSON.stringify([offersNext, tab?.name, tab?.icon]),
    offersNext,
    data,
    description,
  };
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
/** Shows and hides what the open tab and the threads allow now. Also after a machine is back. */
export function syncThreadToasts(): void {
  if (!notifications.isEmpty()) return notifications.sync();
  stopObserving?.();
  stopObserving = null;
}

/** Only while there are notifications, because the threads change often. */
function observe(): void {
  if (stopObserving !== null) return;
  window.addEventListener("focus", syncThreadToasts);
  const stops = [
    () => window.removeEventListener("focus", syncThreadToasts),
    observeNotificationTabs(syncThreadToasts),
    // A toast can arrive before the sidebar row of its thread.
    useUpNextStore.subscribe(syncThreadToasts),
  ];
  stopObserving = () => {
    for (const stop of stops) stop();
  };
}

/**
 * Fork: takes the place of `toastManager` for the in-app notifications of a thread, and applies
 * their settings. While the open tab mutes the tab of the thread, a notification waits without a
 * toast. When it shows, it says what the thread asks then. The id is for `closeThreadToast`.
 */
export const threadToasts = (
  thread: ScopedThreadRef,
  kind: "completion" | "input",
  state: Pick<ThreadNotificationObservation, "attention" | "completedAt">,
  askAgain: AskAgain,
) => ({
  add(options: ToastOptions): string {
    const inAppKind = kind === "input" ? "attention" : kind;
    const news = newsOf(state);
    if (reading !== null) {
      reading.found = { kind: inAppKind, options, news };
      return reading.id;
    }
    if (timeoutOf(inAppKind) === null) return randomUUID();
    const tabs = readNotificationTabs();
    const visitedAt = tabs.visitOf(thread);
    const content: Content = {
      id: "",
      thread,
      kind: inAppKind,
      options,
      visitedAt,
      announced: new Set([news]),
      askAgain,
      shown: "",
      offersNext: false,
    };
    content.id = notifications.add(scopedThreadKey(thread), content, tabs);
    observe();
    return content.id;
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
