import { getMessages, msg } from "gt-react";

import type { DraftId, DraftThreadState } from "../composerDraftStore";
import { whileDestinationStays } from "./forkSendDestination";

/**
 * Fork: the approval of a message that goes to the workspace of `draftThread`, the draft as the
 * user sent it. It ends when the draft goes elsewhere, so nobody is asked about a place they left.
 */
export function stayingWithDraft<
  Input extends { readonly signal?: AbortSignal },
  Outcome extends { readonly status: string },
>(ask: (input: Input) => Promise<Outcome>) {
  return async (
    input: Omit<Input, "signal"> & {
      readonly draftId?: DraftId | null;
      readonly draftThread?: DraftThreadState | null;
    },
  ): Promise<Outcome | { readonly status: "blocked"; readonly message: string }> => {
    const outcome = await whileDestinationStays(input.draftId, input.draftThread, (signal) =>
      ask({ ...input, signal } as unknown as Input),
    );
    if (outcome !== "left") return outcome;
    const changed = msg("Draft changed while preparing this message. Review it and send again.");
    return { status: "blocked", message: (await getMessages())(changed) };
  };
}
