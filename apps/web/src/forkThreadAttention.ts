import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { hasUnseenPermissionDenial } from "@t3tools/client-runtime/state/thread-settled";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";

import {
  isSnoozedForNotification,
  type ThreadNotificationKind,
  type ThreadNotificationObservation,
} from "./components/ThreadNotificationCoordinator.logic";
import type { TrackNotification } from "./components/ThreadNotificationCoordinator";
import { isMutedByOpenTab } from "./forkNotificationTabs";
import { showInstalledAppNotification } from "./installedApp";
import { hasNotificationSound } from "./threadNotifications";

/** Fork: whether a notification of this thread makes a sound now. A muting tab keeps it back. */
export const hasThreadSound = (
  mode: Parameters<typeof hasNotificationSound>[0],
  environmentId: EnvironmentId,
  threadId: ThreadId,
): boolean => hasNotificationSound(mode) && !isMutedByOpenTab({ environmentId, threadId });

/** Fork: the installed app shows a system notification through its service worker. */
export function showThroughWorker(
  input: Parameters<TrackNotification>[0] & { readonly title: string; readonly body: string },
  open: () => void,
  track: TrackNotification,
): void {
  const { title, body, tag, environmentId, threadId } = input;
  void showInstalledAppNotification(
    title,
    { body, tag, url: `/${environmentId}/${threadId}` },
    open,
  )
    .then((shown) => {
      if (shown) track(input, shown, { replacedByTag: true });
    })
    .catch(() => undefined);
}

/** Names what a thread asks, or the completion that it tells. */
export const newsOf = ({
  attention,
  completedAt,
}: Pick<ThreadNotificationObservation, "attention" | "completedAt">): string =>
  attention ?? `completed:${completedAt}`;

/**
 * Fork: whether news is over before it shows: the thread finished, failed or reached a limit, or
 * asks nothing any more. A thread shows one request at a time, so behind another request this one
 * can still be open. It shows then, because the gate announces it only once.
 */
export const isWithdrawn = (
  news: Parameters<typeof newsOf>[0],
  now: Pick<ThreadNotificationObservation, "attention" | "completedAt" | "requestId">,
): boolean => now.requestId === null && newsOf(now) !== newsOf(news);

const coming = new Set<string>();
const comingKey = (thread: ScopedThreadRef, news: string) => `${scopedThreadKey(thread)} ${news}`;
/** Fork: the gate announces this news once its text is loaded. Returns how to say that it did. */
export function expectNews(
  environmentId: EnvironmentId,
  threadId: ThreadId,
  state: ThreadNotificationObservation,
): () => void {
  const key = comingKey({ environmentId, threadId }, newsOf(state));
  coming.add(key);
  return () => void coming.delete(key);
}
export const isComing = (thread: ScopedThreadRef, news: string): boolean =>
  coming.has(comingKey(thread, news));

interface ThreadState extends ThreadNotificationObservation {
  readonly thread: EnvironmentThreadShell;
}

/**
 * Fork: presents what an agent thread asks or tells now, for a notification that waited. The gate
 * announces each request once, so an older request that is open again comes back only this way. The
 * notification shows it only when the gate announced it (`forkInAppNotifications.tsx`).
 */
export function presentCurrentAttention<State extends ThreadState>(
  machine:
    | { readonly previous: ReadonlyMap<ThreadId, State>; readonly reconnecting: boolean }
    | undefined,
  threadId: ThreadId,
  present: (state: State, kind: ThreadNotificationKind) => void,
): "unknown" | void {
  if (machine === undefined || machine.reconnecting) return "unknown";
  const state = machine.previous.get(threadId);
  if (state === undefined || state.thread.archivedAt !== null) return;
  if (state.attention !== null) return present(state, "input");
  if (!state.settled) return;
  if (isSnoozedForNotification(state.thread, state.completedAt, Date.now())) return;
  present(state, hasUnseenPermissionDenial(state.thread) ? "input" : "completion");
}
