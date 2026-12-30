import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import {
  deriveLogicalProjectKeyFromSettings,
  type selectProjectGroupingSettings,
} from "@t3tools/client-runtime/state/project-grouping";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";

import { type DraftId, useComposerDraftStore } from "../../composerDraftStore";
import { trackDraftCheckout } from "../../lib/forkDraftCheckout";

/** The draft of the checkout that the dialog prepares. One dialog is open at a time. */
let preparing: DraftId | null = null;

/** Fork: the checkout of the dialog ends when its draft goes elsewhere, as every other one does. */
export function trackDialogCheckout(input: {
  readonly activeProject: EnvironmentProject | null;
  readonly projectGroupingSettings: ReturnType<typeof selectProjectGroupingSettings>;
  /** The draft on screen. */
  readonly draftId: DraftId | null;
}) {
  return (mode: "local" | "worktree", applied: Promise<boolean>): (() => boolean) => {
    const { activeProject: project, projectGroupingSettings, draftId } = input;
    if (!project) return () => true;
    const key = deriveLogicalProjectKeyFromSettings(project, projectGroupingSettings);
    const readStored = () =>
      useComposerDraftStore.getState().getDraftSessionByLogicalProjectKey(key);
    preparing = readStored()?.draftId ?? draftId;
    // It gets a draft of its own, unless the user opened one for the project meanwhile.
    if (!preparing) return () => readStored() === null;
    return trackDraftCheckout(
      preparing,
      scopeProjectRef(project.environmentId, project.id),
      mode,
      applied,
    );
  };
}

/**
 * Puts a finished checkout on the draft that it was started for, when the project has a newer draft
 * by now. False when the newest one is that draft, and nothing is done.
 */
export function applyToPreparingDraft(
  newest: DraftId | undefined,
  checkout: Parameters<
    ReturnType<typeof useComposerDraftStore.getState>["setDraftThreadContext"]
  >[1],
): boolean {
  if (preparing === null || preparing === newest) return false;
  useComposerDraftStore.getState().setDraftThreadContext(preparing, checkout);
  return true;
}
