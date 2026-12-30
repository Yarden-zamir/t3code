import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { hasUnseenPermissionDenial } from "@t3tools/client-runtime/state/thread-settled";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";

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

interface ThreadState extends ThreadNotificationObservation {
  readonly raw: Pick<OrchestrationV2ThreadShell, "latestRunStopRequested" | "latestRunQuiet">;
  readonly thread: EnvironmentThreadShell;
}

/**
 * Fork: presents what an agent thread asks or tells now, for a notification that waited. The gate
 * announces each request once, so an older request that is open again comes back only this way.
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
  const isQuiet = state.raw.latestRunStopRequested === true || state.raw.latestRunQuiet === true;
  if (!state.settled || isQuiet) return;
  if (isSnoozedForNotification(state.thread, state.completedAt, Date.now())) return;
  present(state, hasUnseenPermissionDenial(state.thread) ? "input" : "completion");
}
