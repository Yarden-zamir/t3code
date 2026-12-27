// Fork: the tab rules live in client-runtime, so web and mobile put each thread in the same tab.
export * from "@t3tools/client-runtime/state/sidebarTabs";

/** The thread with the visit of this client, if its server keeps none. The rules read it. */
export function withLocalVisit<T extends { readonly lastVisitedAt?: string | null }>(
  thread: T,
  localLastVisitedAt: string | undefined,
): T {
  return thread.lastVisitedAt === undefined && localLastVisitedAt !== undefined
    ? { ...thread, lastVisitedAt: localLastVisitedAt }
    : thread;
}
