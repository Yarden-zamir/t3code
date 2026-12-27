import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { create } from "zustand";

import {
  composerDraftHasUserContent,
  type DraftId,
  useComposerDraftStore,
} from "../../composerDraftStore";
import { readPendingWorkspaceDefault } from "../../lib/draftWorkspaceDefaults";
import {
  countPreparingComposerImages,
  usePreparingComposerImageStore,
} from "./preparingComposerImages";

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

/** Route thread keys, as for the send lock. */
const useWaitingSends = create<{ readonly threadKeys: ReadonlySet<string> }>(() => ({
  threadKeys: new Set(),
}));

export function useDraftSendWaits(routeThreadKey: string): boolean {
  return useWaitingSends(({ threadKeys }) => threadKeys.has(routeThreadKey));
}

/**
 * Fork: the wait of a send for the draft's workspace, shown as busy. The send belongs to the draft
 * in its project and machine: the wait ends unsent, as "moved" or false, when the draft moves or
 * is emptied. The read itself can take for ever.
 */
export function waitForDraftDefault(
  draftId: DraftId,
): ReturnType<typeof readPendingWorkspaceDefault> {
  const pending = readPendingWorkspaceDefault(draftId);
  const readDraft = () => useComposerDraftStore.getState().getDraftSession(draftId);
  const sentFrom = readDraft();
  if (!pending || !sentFrom) return pending;
  const { promise: ended, resolve: end } = Promise.withResolvers<false | "moved">();
  const check = () => {
    const draft = readDraft();
    if (draft?.environmentId !== sentFrom.environmentId || draft.projectId !== sentFrom.projectId) {
      end("moved");
    } else if (isEmptyDraft(draftId, "")) end(false);
  };
  const stopWatchingDraft = useComposerDraftStore.subscribe(check);
  // A prepared image leaves this store just before it joins the draft, in the same tick.
  const stopWatchingImages = usePreparingComposerImageStore.subscribe(() => queueMicrotask(check));
  const threadKey = scopedThreadKey(scopeThreadRef(sentFrom.environmentId, sentFrom.threadId));
  useWaitingSends.setState(({ threadKeys }) => ({
    threadKeys: new Set(threadKeys).add(threadKey),
  }));
  return Promise.race([pending, ended]).finally(() => {
    stopWatchingDraft();
    stopWatchingImages();
    useWaitingSends.setState(({ threadKeys }) => ({
      threadKeys: new Set([...threadKeys].filter((key) => key !== threadKey)),
    }));
  });
}
