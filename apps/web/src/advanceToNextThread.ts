import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";

import { advanceUpNextAfterSend, readUpNext } from "./upNext/upNextStore";

/** Snapshots the thread after `threadRef` in the list; the returned function navigates there. */
type PlanAdvanceToNextThread = (threadRef: ScopedThreadRef) => () => void;

let registeredPlanner: PlanAdvanceToNextThread | null = null;

export function registerAdvanceToNextThread(planner: PlanAdvanceToNextThread): () => void {
  registeredPlanner = planner;
  return () => {
    if (registeredPlanner === planner) registeredPlanner = null;
  };
}

/** Null means no sidebar is mounted to supply the list order. */
export function planAdvanceToNextThread(threadRef: ScopedThreadRef): (() => void) | null {
  // Fork: Up next is the list while it is on. Another thread, in a panel, keeps the sidebar order.
  if (readUpNext()?.routeKey === scopedThreadKey(threadRef)) return advanceUpNextAfterSend;
  return registeredPlanner?.(threadRef) ?? null;
}
