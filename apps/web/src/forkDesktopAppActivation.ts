import type {
  DesktopAppActivationCheckout,
  DesktopAppActivationRequest,
} from "@t3tools/contracts/desktopAppActivation";
import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ScopedProjectRef } from "@t3tools/contracts/environment";
import type { AnyRouter } from "@tanstack/react-router";

import { hasPendingKeys } from "./components/chat/pendingKeys";
import { countPreparingComposerImages } from "./components/chat/preparingComposerImages";
import {
  composerDraftHasUserContent,
  type DraftId,
  useComposerDraftStore,
} from "./composerDraftStore";
import type { DesktopAppActivationDependencies } from "./desktopAppActivation";
import { announceDeparture } from "./lib/forkSendDestination";
import { resolveThreadRouteTarget } from "./threadRoutes";

/** Whether the command of the request stopped waiting. */
export const isGivenUp = (
  { expiresAt = Infinity }: DesktopAppActivationRequest,
  signal: AbortSignal | undefined,
): boolean => signal?.aborted === true || Date.now() >= expiresAt;

const creations = new Map<string, Promise<ProjectId>>();

/**
 * Fork: ends a request at its next step once its command stopped waiting. The deadline decides: the
 * cancel can arrive later than that. A project that is being added cannot be stopped, so the next
 * request for that folder joins it.
 */
export function untilCancelled(
  request: DesktopAppActivationRequest,
  signal: AbortSignal | undefined,
  dependencies: DesktopAppActivationDependencies,
): DesktopAppActivationDependencies {
  const assertAwaited = () => {
    if (isGivenUp(request, signal)) throw new Error("The command stopped waiting.");
  };
  return {
    ...dependencies,
    createProject: async (environmentId, workspaceRoot) => {
      assertAwaited();
      const key = `${environmentId}:${workspaceRoot}`;
      const creation =
        creations.get(key) ??
        dependencies
          .createProject(environmentId, workspaceRoot)
          // Listed first: until then a next request would not find it, and add it again.
          .then(async (projectId) => {
            await dependencies.waitForProject({ environmentId, projectId });
            return projectId;
          })
          .finally(() => creations.delete(key));
      creations.set(key, creation);
      return creation;
    },
    openThread: async (project, checkout) => {
      assertAwaited();
      return dependencies.openThread(project, checkout);
    },
  };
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
  const open = resolveThreadRouteTarget(router.state.matches.at(-1)?.params ?? {});
  const chosen = checkout && ({ ...checkout, envMode: "worktree" } as const);
  if (open?.kind !== "draft") return chosen ?? undefined;
  const { draftId } = open;
  const { getComposerDraft, getDraftSession, getDraftSessionByLogicalProjectKey } =
    useComposerDraftStore.getState();
  const isEmpty = (id: DraftId) =>
    !hasPendingKeys(id) &&
    countPreparingComposerImages(id) === 0 &&
    !composerDraftHasUserContent(getComposerDraft(id));
  const draft = getDraftSession(draftId);
  const stored = draft && getDraftSessionByLogicalProjectKey(draft.logicalProjectKey);
  // The new thread handler reuses a draft on these conditions, and makes a new one otherwise. It
  // prefers the stored draft of the project to the one that is open.
  const isReused =
    draft?.projectId === project.projectId &&
    draft.environmentId === project.environmentId &&
    draft.group == null &&
    isEmpty(draftId) &&
    (!stored || stored.draftId === draftId || !!stored.promotedTo || !isEmpty(stored.draftId));
  // The user chose this folder, also when the draft has it already and a checkout is on its way.
  if (isReused) announceDeparture(draftId);
  if (chosen) return chosen;
  return isReused && draft.worktreePath != null
    ? ({ worktreePath: null, branch: null, envMode: "local" } as const)
    : undefined;
}
