/**
 * Fork: a checkout that is still prepared belongs to the workspace that the draft had when it
 * started. When the user gives the draft another workspace meanwhile, that later choice stands.
 */
import type { ScopedProjectRef } from "@t3tools/contracts/environment";

import { type DraftId, type DraftThreadState, useComposerDraftStore } from "../composerDraftStore";
import {
  draftMoved,
  dropWorkspaceDefault,
  trackPendingDraftCheckout,
} from "./draftWorkspaceDefaults";

/**
 * Whether the user chose another folder or base for the draft since `from`. A default that loads
 * late, and the base branch that the picker fills in, are no choice.
 */
function choseOtherWorkspace(from: DraftThreadState, now: DraftThreadState): boolean {
  return (
    now.worktreePath !== from.worktreePath ||
    (from.branch !== null && now.branch !== from.branch) ||
    (now.workspaceExplicit === true &&
      (now.envMode !== from.envMode || now.startFromOrigin !== from.startFromOrigin))
  );
}

/** Whether a message sent from the draft at `from` would reach another machine, project or folder. */
export function goesElsewhere(from: DraftThreadState, now: DraftThreadState | null): boolean {
  return now !== null && (draftMoved(from, now) || choseOtherWorkspace(from, now));
}

const readDraft = (draftId: DraftId) => useComposerDraftStore.getState().getDraftSession(draftId);

/** Whether the draft left the machine and project that its message is about to go to. */
export function hasDraftLeft(
  draftId: DraftId | null | undefined,
  destination: ScopedProjectRef,
): boolean {
  return draftId != null && draftMoved(destination, readDraft(draftId));
}

/** Watches the destination of a message during a wait. The result says whether it changed. */
export function watchDestination(
  draftId: DraftId | null | undefined,
  destination: ScopedProjectRef,
): () => boolean {
  const from = draftId ? readDraft(draftId) : null;
  return () =>
    hasDraftLeft(draftId, destination) ||
    (draftId != null && from !== null && goesElsewhere(from, readDraft(draftId)));
}

const pendingWorktrees = new Map<DraftId, () => void>();

/** `trackPendingDraftCheckout`, which also ends when the user chooses another workspace. */
export function trackDraftCheckout(
  draftId: DraftId,
  projectRef: ScopedProjectRef,
  mode: "local" | "worktree",
  checkoutReady: Promise<boolean>,
): () => boolean {
  const from = readDraft(draftId);
  const { promise: replaced, resolve } = Promise.withResolvers<"moved">();
  let isReplaced = false;
  const replace = () => {
    isReplaced = true;
    stop();
    resolve("moved");
  };
  const unsubscribe = useComposerDraftStore.subscribe(() => {
    const now = readDraft(draftId);
    if (from !== null && now !== null && choseOtherWorkspace(from, now)) replace();
  });
  const stop = () => {
    unsubscribe();
    if (pendingWorktrees.get(draftId) === replace) pendingWorktrees.delete(draftId);
  };
  // A local checkout changes the project folder itself, so a draft opened there still waits for it.
  if (mode === "worktree") pendingWorktrees.set(draftId, replace);
  else pendingWorktrees.delete(draftId);
  const isCurrent = trackPendingDraftCheckout(
    draftId,
    projectRef,
    Promise.race([checkoutReady, replaced]),
  );
  void checkoutReady.then(stop, stop);
  return () => {
    // The caller applies the checkout next, which is no choice of the user.
    stop();
    return !isReplaced && isCurrent();
  };
}

/** The user opened the draft for the folder that it already has, so no pending worktree joins it. */
export function dropPendingWorktree(draftId: DraftId): void {
  pendingWorktrees.get(draftId)?.();
}

/** A draft opened anew waits for nothing that its last opening started. */
export function dropPendingWorkspace(draftId: DraftId): void {
  dropWorkspaceDefault(draftId);
  dropPendingWorktree(draftId);
}
