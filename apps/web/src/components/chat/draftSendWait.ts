import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { create } from "zustand";

import {
  composerDraftHasUserContent,
  type DraftId,
  useComposerDraftStore,
} from "../../composerDraftStore";
import { draftMoved, readPendingWorkspaceDefault } from "../../lib/draftWorkspaceDefaults";
import { useStableCallback } from "../../hooks/useStableCallback";
import { isRebalanced, takeMovedSend, watchDeparture } from "../../lib/forkSendDestination";
import { reportMessageStayed } from "./forkMessageStayed";
import {
  countPreparingComposerImages,
  usePreparingComposerImageStore,
} from "./preparingComposerImages";

/**
 * Fork: whether a send from this draft has nothing to send. Such a send must not wait: a waiting
 * send holds the draft's send lock, and the message typed meanwhile would be refused.
 */
function isEmptyDraft(draftId: DraftId | null, editorPrompt: string): boolean {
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
 * Fork: a waiting send belongs to the draft in its project and machine. Its wait ends unsent, with
 * `moved` or false, when the user moves the draft or empties it. What it waits for can take for ever.
 */
export function endWithDraft<T, Moved>(
  draftId: DraftId | null,
  pending: Promise<T> | null,
  moved: Moved,
): Promise<T | Moved | false> | null {
  const readDraft = () => draftId && useComposerDraftStore.getState().getDraftSession(draftId);
  const sentFrom = readDraft();
  if (!pending || !draftId || !sentFrom) return pending;
  const { promise: ended, resolve: end } = Promise.withResolvers<Moved | false>();
  const check = () => {
    const draft = readDraft();
    if (!draft || (draftMoved(sentFrom, draft) && !isRebalanced(sentFrom, draft))) end(moved);
    else if (isEmptyDraft(draftId, "")) end(false);
  };
  // Another machine or folder that still opens: the message must not leave before it did.
  const stopWatchingDeparture = watchDeparture(draftId, () => end(moved));
  const stopWatchingDraft = useComposerDraftStore.subscribe(check);
  // A prepared image can leave this store just before it joins the draft, in the same tick.
  const stopWatchingImages = usePreparingComposerImageStore.subscribe(() => queueMicrotask(check));
  return Promise.race([pending, ended]).finally(() => {
    stopWatchingDeparture();
    stopWatchingDraft();
    stopWatchingImages();
  });
}

/** Fork: the wait of a send for the draft's workspace, shown as busy. */
export function waitForDraftDefault(draftId: DraftId) {
  const wait = endWithDraft(draftId, readPendingWorkspaceDefault(draftId), "moved" as const);
  const draft = useComposerDraftStore.getState().getDraftSession(draftId);
  if (!wait || !draft) return wait;
  const threadKey = scopedThreadKey(scopeThreadRef(draft.environmentId, draft.threadId));
  useWaitingSends.setState(({ threadKeys }) => ({
    threadKeys: new Set(threadKeys).add(threadKey),
  }));
  return wait.finally(() =>
    useWaitingSends.setState(({ threadKeys }) => ({
      threadKeys: new Set([...threadKeys].filter((key) => key !== threadKey)),
    })),
  );
}

/**
 * Fork: the send of a composer. An empty draft skips the waits. When auto balance moved the draft
 * while its images were prepared, the send starts again in the render for the new machine.
 */
export function useDraftSend<
  Args extends [unknown?, unknown?, unknown?, directAnnotation?: unknown, ...unknown[]],
>(
  send: (...args: Args) => Promise<void>,
  sendWithRouting: (...args: Args) => Promise<void>,
  composer: {
    readonly draftId: DraftId | null;
    readonly promptRef: { readonly current: string };
    readonly currentRouteThreadKeyRef: { readonly current: string | null };
  },
) {
  const { draftId, promptRef, currentRouteThreadKeyRef } = composer;
  const sendLatest = useStableCallback(sendWithRouting);
  return async (...args: Args): Promise<void> => {
    if (!args[3] && isEmptyDraft(draftId, promptRef.current)) return send(...args);
    await sendWithRouting(...args);
    if (!takeMovedSend(draftId)) return;
    const draft = draftId && useComposerDraftStore.getState().getDraftSession(draftId);
    if (!draft) return;
    const threadKey = scopedThreadKey(scopeThreadRef(draft.environmentId, draft.threadId));
    // The draft closed, or the page shows another one: its text must not go in this message.
    if (currentRouteThreadKeyRef.current !== threadKey) return reportMessageStayed();
    return sendLatest(...args);
  };
}
