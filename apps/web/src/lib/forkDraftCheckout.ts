import type { ScopedProjectRef } from "@t3tools/contracts/environment";

import type { DraftId } from "../composerDraftStore";
import { dropWorkspaceDefault, trackPendingDraftCheckout } from "./draftWorkspaceDefaults";
import { announceDeparture, takeDestination, watchDestination } from "./forkSendDestination";

/**
 * Fork: `trackPendingDraftCheckout`, which also ends when the user gives the draft another
 * destination meanwhile. That later choice stands.
 */
export function trackDraftCheckout(
  draftId: DraftId,
  projectRef: ScopedProjectRef,
  mode: "local" | "worktree",
  checkoutReady: Promise<boolean>,
): () => boolean {
  const from = takeDestination(draftId);
  const { promise: replaced, resolve } = Promise.withResolvers<"moved">();
  let isReplaced = false;
  const stop =
    from === null
      ? () => {}
      : watchDestination(
          draftId,
          from,
          () => {
            isReplaced = true;
            resolve("moved");
          },
          // A local checkout changes the project folder itself, so opening that folder waits for it.
          mode === "local" ? "left" : "leaving",
        );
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

/** A draft opened anew waits for nothing that its last opening started. */
export function dropPendingWorkspace(draftId: DraftId): void {
  dropWorkspaceDefault(draftId);
  announceDeparture(draftId);
}
