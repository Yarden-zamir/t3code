/** Fork: what this window does for the drafts beside `composerDraftStore`. */
import { parseScopedThreadKey } from "@t3tools/client-runtime/environment";

import {
  COMPOSER_DRAFT_STORAGE_KEY,
  DraftId,
  hasLosableAttachment,
  partializeComposerDraftStoreState,
  useComposerDraftStore,
} from "./composerDraftStore";
import { draftsEndedElsewhere } from "./lib/composerDraftWindows";
import { joinUnsavedContent } from "./unsavedContent";

/** An attachment that is not stored keeps this window from restarting by itself. */
export const joinUnstoredAttachments = () =>
  joinUnsavedContent("an attachment that is not stored", () =>
    Object.values(useComposerDraftStore.getState().draftsByThreadKey).some(hasLosableAttachment),
  );

/**
 * A draft that another window sent or discarded goes here too, so it leaves Up next. It starts before
 * the user can type, because what is there by then came from storage.
 */
export function startComposerDraftSync(): () => void {
  const read = () =>
    partializeComposerDraftStoreState(useComposerDraftStore.getState()).draftsByThreadKey;
  const loaded = read();
  const onStorage = (event: StorageEvent) => {
    if (event.key !== COMPOSER_DRAFT_STORAGE_KEY) return;
    const { oldValue: before, newValue: after } = event;
    for (const key of draftsEndedElsewhere({ before, after, local: read(), loaded })) {
      const store = useComposerDraftStore.getState();
      const draft = store.draftsByThreadKey[key];
      // An attachment that only this window holds was added here.
      if (draft === undefined || hasLosableAttachment(draft)) continue;
      store.clearComposerContent(
        store.draftThreadsByThreadKey[key] === undefined
          ? (parseScopedThreadKey(key) ?? DraftId.make(key))
          : DraftId.make(key),
      );
    }
  };
  window.addEventListener("storage", onStorage);
  return () => window.removeEventListener("storage", onStorage);
}
