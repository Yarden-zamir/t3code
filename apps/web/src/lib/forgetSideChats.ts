import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { sideChatDescendantIds } from "@t3tools/client-runtime/state/thread-relationships";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";

import { confirmDeletedThreads, forgetDeletedSideThreads } from "./deletedSideThreads";

/**
 * Fork: forgets the side chats that the server deleted with `parent`, unless one was promoted
 * meanwhile. `threads` are the threads that this client knew before the delete.
 */
export function forgetSideChatsOf(
  parent: ScopedThreadRef,
  threads: Parameters<typeof sideChatDescendantIds>[0],
  clearDraftThread: (threadRef: ScopedThreadRef) => void,
): void {
  const refs = sideChatDescendantIds(threads, parent.threadId).map((id) =>
    scopeThreadRef(parent.environmentId, id),
  );
  if (refs.length === 0) return;
  void confirmDeletedThreads(parent.environmentId, refs).then((deleted) =>
    forgetDeletedSideThreads(deleted, clearDraftThread),
  );
}
