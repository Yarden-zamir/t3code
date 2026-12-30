import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import {
  deriveLogicalProjectKeyFromSettings,
  type selectProjectGroupingSettings,
} from "@t3tools/client-runtime/state/project-grouping";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { flushSync } from "react-dom";

import { type DraftId, useComposerDraftStore } from "../../composerDraftStore";
import { trackDraftCheckout } from "../../lib/forkDraftCheckout";

export interface DialogCheckout {
  /** False once the draft went elsewhere, or the project got a draft that this would take over. */
  readonly isWanted: () => boolean;
  /** Puts the checkout on the draft that started it. Absent without one: it gets a new draft. */
  readonly apply?: (checkout: {
    readonly branch: string;
    readonly worktreePath: string | null;
    readonly pullRequestUrl: string;
  }) => void;
}

/**
 * Fork: a checkout from the dialog belongs to the draft that started it, which can be one of a
 * group, and not to the newest draft of the project. It ends when that draft goes elsewhere.
 */
export function startDialogCheckout(input: {
  readonly activeProject: EnvironmentProject | null;
  readonly projectGroupingSettings: ReturnType<typeof selectProjectGroupingSettings>;
  /** The draft on screen. */
  readonly draftId: DraftId | null;
}) {
  return (mode: "local" | "worktree", applied: Promise<boolean>): DialogCheckout => {
    const { activeProject: project, projectGroupingSettings } = input;
    if (!project) return { isWanted: () => true };
    const key = deriveLogicalProjectKeyFromSettings(project, projectGroupingSettings);
    const { getDraftSessionByLogicalProjectKey, setDraftThreadContext } =
      useComposerDraftStore.getState();
    const readStored = () => getDraftSessionByLogicalProjectKey(key)?.draftId;
    const draftId = input.draftId ?? readStored();
    if (!draftId) return { isWanted: () => readStored() === undefined };
    const projectRef = scopeProjectRef(project.environmentId, project.id);
    return {
      isWanted: trackDraftCheckout(draftId, projectRef, mode, applied),
      apply: ({ branch, worktreePath, pullRequestUrl }) =>
        // A waiting send resumes right after this and must render the checkout first.
        flushSync(() =>
          setDraftThreadContext(draftId, {
            branch,
            worktreePath,
            envMode: worktreePath === null ? "local" : "worktree",
            checkoutPullRequest: { url: pullRequestUrl, branch },
          }),
        ),
    };
  };
}
