import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { sideChatDescendantIds } from "@t3tools/client-runtime/state/thread-relationships";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";

import { useClosedViewStore } from "../closedViewStore";
import { useRightPanelStore, type ThreadSurface } from "../rightPanelStore";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { threadTitlesRead } from "../state/orchestration";
import { removeThreadDetailsExpanded } from "../threadDetailsExpandedStore";
import { releaseComposerDraftUploads } from "./composerDraftUploads";

/**
 * Fork: forgets what this client kept for threads the server deleted with a parent, such as its
 * side chats: draft uploads, drafts and expanded details, and their tabs in `panelRef`'s panel.
 */
export function forgetDeletedSideThreads(
  threadRefs: ReadonlyArray<ScopedThreadRef>,
  clearDraftThread: (threadRef: ScopedThreadRef) => void,
  panelRef: ScopedThreadRef | null = null,
): void {
  for (const threadRef of threadRefs) {
    releaseComposerDraftUploads(threadRef);
    clearDraftThread(threadRef);
    removeThreadDetailsExpanded(threadRef);
    if (panelRef === null) continue;
    const surface: ThreadSurface = {
      id: `thread:${threadRef.threadId}`,
      kind: "thread",
      threadId: threadRef.threadId,
    };
    useRightPanelStore.getState().closeSurface(panelRef, surface.id);
    useClosedViewStore.getState().forget({ kind: "panel-tab", threadRef: panelRef, surface });
  }
}

/**
 * Fork: the `candidates` the server no longer has, read after a delete committed. A side chat
 * another client promoted meanwhile survives the delete, archived or not, so its draft must stay.
 * Resolves none when the read fails.
 */
export async function confirmDeletedThreads(
  environmentId: ScopedThreadRef["environmentId"],
  candidates: ReadonlyArray<ScopedThreadRef>,
): Promise<ReadonlyArray<ScopedThreadRef>> {
  // Thread titles leave out deleted threads only; archived ones are still there.
  const titles = await runAtomCommand(appAtomRegistry, threadTitlesRead, {
    environmentId,
    input: { threadIds: candidates.map((ref) => ref.threadId) },
  });
  if (titles._tag === "Failure") return [];
  return candidates.filter((ref) => titles.value[ref.threadId] === undefined);
}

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
