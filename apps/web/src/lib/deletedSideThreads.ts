import { shellSnapshotSequence } from "@t3tools/client-runtime/state/shell";
import type { ScopedThreadRef } from "@t3tools/contracts";

import { useClosedViewStore } from "../closedViewStore";
import { useRightPanelStore, type ThreadSurface } from "../rightPanelStore";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { readThreadShell } from "../state/entities";
import { environmentShell } from "../state/shell";
import { removeThreadDetailsExpanded } from "../threadDetailsExpandedStore";
import { releaseComposerDraftUploads } from "./composerDraftUploads";

const SHELL_CATCH_UP_MS = 10_000;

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
 * Fork: the `candidates` a delete committed at `sequence` removed, read once this client's shell
 * has applied it. A side chat another client promoted meanwhile survives the delete, so its draft
 * must stay. Resolves none when the shell does not catch up.
 */
export function confirmDeletedThreads(
  environmentId: ScopedThreadRef["environmentId"],
  sequence: number,
  candidates: ReadonlyArray<ScopedThreadRef>,
): Promise<ReadonlyArray<ScopedThreadRef>> {
  const atom = environmentShell.stateValueAtom(environmentId);
  const removed = () => candidates.filter((ref) => readThreadShell(ref) === null);
  const applied = () => shellSnapshotSequence(appAtomRegistry.get(atom));
  const caughtUp = () => (applied() ?? -1) >= sequence;
  // Without a shell this client cannot tell which ones the server kept.
  if (applied() === undefined) return Promise.resolve([]);
  if (caughtUp()) return Promise.resolve(removed());
  return new Promise((resolve) => {
    let unsubscribe = () => {};
    const finish = (refs: ReadonlyArray<ScopedThreadRef>) => {
      clearTimeout(timer);
      unsubscribe();
      resolve(refs);
    };
    const timer = setTimeout(() => finish([]), SHELL_CATCH_UP_MS);
    unsubscribe = appAtomRegistry.subscribe(atom, () => {
      if (caughtUp()) finish(removed());
    });
  });
}
