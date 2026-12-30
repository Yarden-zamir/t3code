import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";

import { type DraftId, useComposerDraftStore } from "../../composerDraftStore";
import { draftFanoutSelectionsAtom } from "./chatViewSend";

/**
 * Fork: the selected models of a draft, on the machine and thread that it has now. The draft takes
 * its selection along when it moves, so the key of the send can belong to the machine it left.
 */
export function presentFanoutSelections(draftId: DraftId | null, sentFromKey: string) {
  const draft = draftId && useComposerDraftStore.getState().getDraftSession(draftId);
  return draftFanoutSelectionsAtom(
    draft ? scopedThreadKey(scopeThreadRef(draft.environmentId, draft.threadId)) : sentFromKey,
  );
}
