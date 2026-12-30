import { pastedSecretReferenceFiles } from "@t3tools/client-runtime/secret-request";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedProjectRef } from "@t3tools/contracts/environment";

import { type DraftId, type DraftSessionState, useComposerDraftStore } from "../composerDraftStore";

/** Fork: the draft, when it can go to a project on `environmentId`. A saved key stays on its machine. */
export function movableDraft(
  draftId: DraftId | null | undefined,
  environmentId: EnvironmentId,
): DraftSessionState | null {
  if (!draftId) return null;
  const store = useComposerDraftStore.getState();
  const session = store.getDraftSession(draftId);
  if (session === null || session.promotedTo != null) return null;
  const { prompt = "" } = store.getComposerDraft(draftId) ?? {};
  return session.environmentId !== environmentId && pastedSecretReferenceFiles(prompt).length > 0
    ? null
    : session;
}

/** Fork: `movableDraft`, when it is a draft of the project that goes to the other machine. */
export function movableDraftOf(
  project: ScopedProjectRef,
  draftId: DraftId | null | undefined,
  environmentId: EnvironmentId,
): DraftSessionState | null {
  const session = movableDraft(draftId, environmentId);
  return session?.environmentId === project.environmentId && session.projectId === project.projectId
    ? session
    : null;
}
