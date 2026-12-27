import { create } from "zustand";

import {
  composerDraftHasUserContent,
  type DraftId,
  useComposerDraftStore,
} from "../../composerDraftStore";
import { countPreparingComposerImages } from "./preparingComposerImages";

/**
 * Fork: whether a send from this draft has nothing to send. Such a send must not wait: a waiting
 * send holds the draft's send lock, and the message typed meanwhile would be refused.
 */
export function isEmptyDraft(draftId: DraftId | null, editorPrompt: string): boolean {
  return (
    draftId !== null &&
    editorPrompt.trim().length === 0 &&
    !composerDraftHasUserContent(useComposerDraftStore.getState().getComposerDraft(draftId)) &&
    countPreparingComposerImages(draftId) === 0
  );
}

const useWaitingDrafts = create<{ readonly draftIds: ReadonlySet<DraftId> }>(() => ({
  draftIds: new Set(),
}));

/** Fork: shows the draft's send as busy until `wait` ends, also after the user left and came back. */
export function showDraftSendWait(draftId: DraftId | null, wait: Promise<unknown>): void {
  if (draftId === null) return;
  useWaitingDrafts.setState(({ draftIds }) => ({ draftIds: new Set(draftIds).add(draftId) }));
  const end = () =>
    useWaitingDrafts.setState(({ draftIds }) => ({
      draftIds: new Set([...draftIds].filter((id) => id !== draftId)),
    }));
  wait.then(end, end);
}

export function useDraftSendWaits(draftId: DraftId | null): boolean {
  return useWaitingDrafts(({ draftIds }) => draftId !== null && draftIds.has(draftId));
}
