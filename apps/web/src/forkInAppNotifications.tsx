import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { T } from "gt-react";

import { getClientSettings } from "./hooks/useSettings";
import { threadNotificationTag } from "./threadNotifications";
import { type ThreadToastData, toastManager } from "./components/ui/toast";
import { makeThreadNext, readUpNext, useUpNextStore } from "./upNext/upNextStore";
import {
  type InAppNotificationKind,
  inAppNotificationTimeout,
} from "./forkInAppNotifications.logic";

type ThreadToast = { readonly threadKey: string; readonly data: ThreadToastData | undefined };
const openToasts = new Map<string, Map<string, ThreadToast>>();

const canQueue = (threadKey: string, snapshot = readUpNext()) =>
  snapshot?.canQueue(threadKey) ?? false;

// Spread, because the props type of the toast knows no data attributes. See `observeUpNextInput`.
const PICK_ATTRIBUTE = { "data-up-next-pick": "" };

function toastData(toastId: () => string, { threadKey, data }: ThreadToast): ThreadToastData {
  if (!canQueue(threadKey)) return data ?? {};
  return {
    ...data,
    actionLayout: "stacked-end",
    secondaryActionProps: {
      ...PICK_ATTRIBUTE,
      children: <T>Make this next</T>,
      onClick: () => {
        if (makeThreadNext(threadKey)) toastManager.close(toastId());
      },
    },
  };
}

// A notification can arrive before its sidebar row, or outlive it. One listener for all of them:
// a provider that unmounts drops its toasts without `onRemove`.
useUpNextStore.subscribe(({ snapshot }, previous) => {
  for (const toasts of openToasts.values()) {
    for (const [id, toast] of toasts) {
      if (canQueue(toast.threadKey, snapshot) === canQueue(toast.threadKey, previous.snapshot))
        continue;
      toastManager.update(id, { data: toastData(() => id, toast) });
    }
  }
});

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
  const key = threadNotificationTag(thread.environmentId, thread.threadId);
  const toasts = openToasts.get(key) ?? new Map<string, ThreadToast>();
  const toast = { threadKey: scopedThreadKey(thread), data: options.data };
  const toastId: string = toastManager.add({
    ...options,
    data: toastData(() => toastId, toast),
    timeout,
    onRemove: () => {
      options.onRemove?.();
      toasts.delete(toastId);
      if (toasts.size === 0 && openToasts.get(key) === toasts) openToasts.delete(key);
    },
  });
  toasts.set(toastId, toast);
  openToasts.set(key, toasts);
  return toastId;
}

/**
 * Fork: with `inAppNotificationClosesOnOpen` on, closes the in-app notifications of a thread once,
 * also when several route listeners ask. Returns whether the setting is on.
 */
export function closeThreadToasts(environmentId: EnvironmentId, threadId: ThreadId): boolean {
  if (!getClientSettings().inAppNotificationClosesOnOpen) return false;
  const key = threadNotificationTag(environmentId, threadId);
  const toasts = openToasts.get(key);
  openToasts.delete(key);
  for (const toastId of toasts?.keys() ?? []) toastManager.close(toastId);
  return true;
}
