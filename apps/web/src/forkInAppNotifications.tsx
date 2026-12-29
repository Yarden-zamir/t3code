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

const openToasts = new Map<string, Set<string>>();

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
  const ids = openToasts.get(key) ?? new Set<string>();
  const threadKey = scopedThreadKey(thread);
  const data = (canQueue: boolean): ThreadToastData =>
    canQueue
      ? {
          ...options.data,
          actionLayout: "stacked-end",
          secondaryActionProps: {
            children: <T>Make this next</T>,
            onClick: () => {
              if (makeThreadNext(threadKey)) toastManager.close(toastId);
            },
          },
        }
      : (options.data ?? {});
  const toastId = toastManager.add({
    ...options,
    data: data(readUpNext()?.canQueue(threadKey) ?? false),
    timeout,
    onRemove: () => {
      unsubscribe();
      options.onRemove?.();
      ids.delete(toastId);
      if (ids.size === 0 && openToasts.get(key) === ids) openToasts.delete(key);
    },
  });
  // A notification can arrive before its sidebar row, or outlive it.
  const unsubscribe = useUpNextStore.subscribe(({ snapshot }, previous) => {
    const canQueue = snapshot?.canQueue(threadKey) ?? false;
    if (canQueue !== (previous.snapshot?.canQueue(threadKey) ?? false)) {
      toastManager.update(toastId, { data: data(canQueue) });
    }
  });
  ids.add(toastId);
  openToasts.set(key, ids);
  return toastId;
}

/**
 * Fork: with `inAppNotificationClosesOnOpen` on, closes the in-app notifications of a thread once,
 * also when several route listeners ask. Returns whether the setting is on.
 */
export function closeThreadToasts(environmentId: EnvironmentId, threadId: ThreadId): boolean {
  if (!getClientSettings().inAppNotificationClosesOnOpen) return false;
  const key = threadNotificationTag(environmentId, threadId);
  const ids = openToasts.get(key);
  openToasts.delete(key);
  for (const toastId of ids ?? []) toastManager.close(toastId);
  return true;
}
