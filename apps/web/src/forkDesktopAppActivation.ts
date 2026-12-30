import type {
  DesktopAppActivationCheckout,
  DesktopAppActivationRequest,
} from "@t3tools/contracts/desktopAppActivation";
import type { ScopedProjectRef } from "@t3tools/contracts/environment";
import type { AnyRouter } from "@tanstack/react-router";

import { useComposerDraftStore } from "./composerDraftStore";
import { resolveThreadRouteTarget } from "./threadRoutes";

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
    const { openedPath, openedCheckout, checkouts } = repository;
    for (const root of [openedPath, openedCheckout?.worktreePath]) {
      const project = root === undefined ? null : findProject(root);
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
  const draft =
    open?.kind === "draft" ? useComposerDraftStore.getState().getDraftSession(open.draftId) : null;
  const isSameProject =
    draft?.projectId === project.projectId && draft.environmentId === project.environmentId;
  return isSameProject && draft.worktreePath != null
    ? ({ worktreePath: null, branch: null, envMode: "local" } as const)
    : undefined;
}
