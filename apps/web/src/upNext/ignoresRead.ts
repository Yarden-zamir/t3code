/** Fork: whether read and unread mean nothing on this device, because Up next runs on decisions. */
import { NEVER_VISITED, outlastsVisits } from "@t3tools/client-runtime/fork/upNext";
import type { ClientSettings } from "@t3tools/contracts/settings";

import { getClientSettings, useClientSettings } from "../hooks/useSettings";
import type { SidebarThreadSummary } from "../types";

const select = (settings: ClientSettings) => settings.upNextEnabled && settings.upNextIgnoresRead;

export const useIgnoresRead = () => useClientSettings(select);
const readIgnoresRead = () => select(getClientSettings());

/** Mark read and unread are left to the threads that a look still changes. */
export const hasReadState = (thread: Parameters<typeof outlastsVisits>[0]) =>
  !readIgnoresRead() || !outlastsVisits(thread);

type Resolved = {
  readonly isUnread: boolean;
  readonly topStatus: { readonly icon: string } | null;
};

/**
 * The status of a sidebar row. Without read and unread, a failure stays one until the user decides,
 * and no row says Done, because every thread of the list is. A parked row keeps its quiet look.
 */
export function useRowStatus<Status extends Resolved, Rest extends ReadonlyArray<unknown>>(
  resolve: (thread: SidebarThreadSummary, visitedAt: string | undefined, ...rest: Rest) => Status,
  isParked: boolean,
  thread: SidebarThreadSummary,
  visitedAt: string | undefined,
  ...rest: Rest
): Status & { readonly showsUnread: boolean } {
  const ignoresRead = useIgnoresRead() && !isParked && outlastsVisits(thread);
  const status = resolve(thread, ignoresRead ? NEVER_VISITED : visitedAt, ...rest);
  if (!ignoresRead) return { ...status, showsUnread: status.isUnread };
  const topStatus = status.topStatus?.icon === "done" ? null : status.topStatus;
  return { ...status, topStatus, showsUnread: false };
}
