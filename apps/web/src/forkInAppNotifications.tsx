import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { T } from "gt-react";
import { useEffect } from "react";

import { getClientSettings } from "./hooks/useSettings";
import { threadNotificationTag } from "./threadNotifications";
import { type ThreadToastData, toastManager } from "./components/ui/toast";
import { makeThreadNext, readUpNext, useUpNextStore } from "./upNext/upNextStore";
import {
  type InAppNotificationKind,
  inAppNotificationTimeout,
} from "./forkInAppNotifications.logic";

interface ThreadToast {
  readonly tag: string;
  readonly threadKey: string;
  readonly data: ThreadToastData | undefined;
  id: string;
  /** Whether it shows "Make this next". */
  offersNext: boolean;
}
const openToasts = new Set<ThreadToast>();

const canQueue = (threadKey: string) => readUpNext()?.canQueue(threadKey) ?? false;

// Spread, because the props type of the toast knows no data attributes. See `observeUpNextInput`.
const PICK_ATTRIBUTE = { "data-up-next-pick": "" };

function toastData(toast: ThreadToast): ThreadToastData {
  const { data, threadKey } = toast;
  const leadingIcon = (
    <>
      {data?.leadingIcon}
      <ThreadToastLink toast={toast} />
    </>
  );
  if (!toast.offersNext) return { ...data, leadingIcon };
  return {
    ...data,
    leadingIcon,
    actionLayout: "stacked-end",
    secondaryActionProps: {
      ...PICK_ATTRIBUTE,
      children: <T>Make this next</T>,
      onClick: () => {
        if (makeThreadNext(threadKey)) toastManager.close(toast.id);
      },
    },
  };
}

/** The toast can arrive before the sidebar row of its thread, or outlive it. */
function followThread(toast: ThreadToast): () => void {
  const sync = () => {
    const offersNext = canQueue(toast.threadKey);
    if (offersNext === toast.offersNext) return;
    toast.offersNext = offersNext;
    toastManager.update(toast.id, { data: toastData(toast) });
  };
  openToasts.add(toast);
  const unsubscribe = useUpNextStore.subscribe(sync);
  sync();
  return () => {
    unsubscribe();
    openToasts.delete(toast);
  };
}

/**
 * Lives in the toast, so its record and its listener end with it, also when the provider drops its
 * toasts without `onRemove`.
 */
function ThreadToastLink({ toast }: { readonly toast: ThreadToast }) {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps the toast manager, which lives outside React, in step with the Up next store
  useEffect(() => followThread(toast), [toast]);
  return null;
}

/**
 * Fork: adds an in-app thread notification with the in-app notification settings, or shows
 * nothing when they turn this kind off. The toast is kept by thread for `closeThreadToasts`.
 */
export function addThreadToast(
  thread: { readonly environmentId: EnvironmentId; readonly threadId: ThreadId },
  kind: InAppNotificationKind,
  options: Parameters<typeof toastManager.add>[0],
): string | null {
  const timeout = inAppNotificationTimeout(kind, getClientSettings());
  if (timeout === null) return null;
  const threadKey = scopedThreadKey(thread);
  const toast: ThreadToast = {
    tag: threadNotificationTag(thread.environmentId, thread.threadId),
    threadKey,
    data: options.data,
    id: "",
    offersNext: canQueue(threadKey),
  };
  toast.id = toastManager.add({ ...options, data: toastData(toast), timeout });
  openToasts.add(toast);
  return toast.id;
}

/**
 * Fork: with `inAppNotificationClosesOnOpen` on, closes the in-app notifications of a thread once,
 * also when several route listeners ask. Returns whether the setting is on.
 */
export function closeThreadToasts(environmentId: EnvironmentId, threadId: ThreadId): boolean {
  if (!getClientSettings().inAppNotificationClosesOnOpen) return false;
  const tag = threadNotificationTag(environmentId, threadId);
  for (const toast of openToasts) {
    if (toast.tag !== tag) continue;
    openToasts.delete(toast);
    toastManager.close(toast.id);
  }
  return true;
}
