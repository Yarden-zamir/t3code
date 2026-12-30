import type {
  DesktopAppActivationCheckout,
  DesktopAppActivationRequest,
} from "@t3tools/contracts/desktopAppActivation";
import type { ScopedProjectRef } from "@t3tools/contracts/environment";
import type { AnyRouter } from "@tanstack/react-router";

import { hasPendingKeys } from "./components/chat/pendingKeys";
import { countPreparingComposerImages } from "./components/chat/preparingComposerImages";
import { composerDraftHasUserContent, useComposerDraftStore } from "./composerDraftStore";
import { dropPendingWorktree } from "./lib/forkDraftCheckout";
import { resolveThreadRouteTarget } from "./threadRoutes";

/**
 * Throws when the command stopped waiting. It reported a timeout, and the user may have opened
 * something else since. The desktop app sets the time, on the clock of the same machine.
 */
export function assertNotExpired({ expiresAt }: DesktopAppActivationRequest): void {
  if (expiresAt !== undefined && Date.now() >= expiresAt) {
    throw new Error("The command stopped waiting before T3 Code could open the project.");
  }
}

/**
 * Fork: the project for a path from outside, and the checkout for its new thread. A project at the
 * path itself wins, then one at the root that the command chose, then one at any other checkout of
 * the repository. The own folder of a project is no separate checkout.
 */
export function findActivationProject<Project>(
  { workspaceRoot, checkout, repository }: DesktopAppActivationRequest,
  findProject: (workspaceRoot: string) => Project | null,
): { readonly project: Project | null; readonly checkout: DesktopAppActivationCheckout | null } {
  if (repository !== undefined) {
    const { openedPaths, openedCheckout, checkouts } = repository;
    for (const root of openedPaths) {
      const project = findProject(root);
      if (project !== null) return { project, checkout: null };
    }
    for (const root of [workspaceRoot, ...checkouts]) {
      const project = findProject(root);
      if (project !== null) return { project, checkout: openedCheckout ?? null };
    }
  }
  return { project: findProject(workspaceRoot), checkout: checkout ?? null };
}

/**
 * The workspace of the new thread. Without a checkout it is the default one of the project. Only an
 * empty draft of the project that is open already would keep the checkout of the path before, so
 * that one goes back to the folder of the project.
 */
export function activationWorkspace(
  project: ScopedProjectRef,
  checkout: DesktopAppActivationCheckout | null,
  router: AnyRouter,
) {
  if (checkout !== null) return { ...checkout, envMode: "worktree" } as const;
  const open = resolveThreadRouteTarget(router.state.matches.at(-1)?.params ?? {});
  if (open?.kind !== "draft") return undefined;
  const { draftId } = open;
  const { getComposerDraft, getDraftSession } = useComposerDraftStore.getState();
  const draft = getDraftSession(draftId);
  // The new thread handler reuses a draft on these conditions, and makes a new one otherwise.
  const isReused =
    draft?.projectId === project.projectId &&
    draft.environmentId === project.environmentId &&
    draft.group == null &&
    !hasPendingKeys(draftId) &&
    countPreparingComposerImages(draftId) === 0 &&
    !composerDraftHasUserContent(getComposerDraft(draftId));
  if (isReused) dropPendingWorktree(draftId);
  return isReused && draft.worktreePath != null
    ? ({ worktreePath: null, branch: null, envMode: "local" } as const)
    : undefined;
}
