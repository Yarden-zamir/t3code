import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";

import type { DraftId } from "../composerDraftStore";
import { draftHasUnsentWork } from "./draftHasUnsentWork";
import { movableDraft } from "./forkDraftMove";
import { announceDeparture } from "./forkSendDestination";

/**
 * Fork: the user chose a project that is not there yet. Announces it now when `moveDraftToProject`
 * will take the draft along later. Otherwise another draft opens, and this one stays as it is.
 */
export function announceMoveToProject(
  draftId: DraftId | null,
  environmentId: EnvironmentId | null,
): void {
  if (draftId === null || environmentId === null) return;
  if (movableDraft(draftId, environmentId) && draftHasUnsentWork(draftId))
    announceDeparture(draftId);
}
