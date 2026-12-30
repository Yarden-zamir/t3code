import {
  terminalThreadWorkspace,
  type TerminalThreadWorkspace,
} from "@t3tools/client-runtime/state/fork-terminal-thread-creation";

import { resolveEffectiveEnvMode } from "./components/BranchToolbar.logic";
import { resolveSendEnvMode } from "./components/ChatView.logic";
import type { DraftThreadState } from "./composerDraftStore";

/** What the project of a draft offers for a new worktree. */
export interface DraftTerminalProject {
  readonly isGitRepo: boolean;
  /** A plain folder that tracks repositories gets a worktree of each of them. */
  readonly tracksGitRepositories: boolean;
  /** For such a plain folder: the branch its repositories start from. Empty means their default. */
  readonly plainProjectBaseBranch: string;
}

/**
 * Fork: where the shell of a draft in Terminal mode runs (`ForkDraftTerminalComposer`), from the
 * workspace choices of the context strip, with the meaning that a chat draft gives them.
 */
export function resolveDraftTerminalWorkspace(
  draft: Pick<DraftThreadState, "envMode" | "worktreePath" | "branch" | "startFromOrigin">,
  project: DraftTerminalProject,
): TerminalThreadWorkspace {
  const envMode = resolveSendEnvMode({
    requestedEnvMode: resolveEffectiveEnvMode({
      activeWorktreePath: draft.worktreePath,
      hasServerThread: false,
      draftThreadEnvMode: draft.envMode,
    }),
    isGitRepo: project.isGitRepo,
    tracksGitRepositories: project.tracksGitRepositories,
  });
  return terminalThreadWorkspace({
    mode: envMode === "worktree" ? "worktree" : "local",
    worktreePath: draft.worktreePath,
    // The same base as a chat send (`planComposerTurn`): `HEAD` is the default of each repository.
    branch:
      envMode === "worktree" && !project.isGitRepo
        ? project.plainProjectBaseBranch || "HEAD"
        : draft.branch,
    startFromOrigin: draft.startFromOrigin,
  });
}

/** The choices that a new worktree of `draft` depends on, to compare before and after. */
export function worktreeChoices(
  draft: Pick<DraftThreadState, "branch" | "startFromOrigin" | "worktreeRepositories"> | null,
  plainProjectBaseBranch: string,
): string {
  return JSON.stringify([
    draft?.branch,
    draft?.startFromOrigin,
    draft?.worktreeRepositories,
    plainProjectBaseBranch,
  ]);
}
