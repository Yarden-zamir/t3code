import type { ScopedThreadRef } from "@t3tools/contracts";

import { useClosedViewStore } from "../closedViewStore";
import { useRightPanelStore, type ThreadSurface } from "../rightPanelStore";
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
