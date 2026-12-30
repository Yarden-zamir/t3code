/**
 * Fork: a subagent watches the pull requests that it opened. Its parent hears each result from it.
 * See `docs/user/subagents.md`.
 */
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import type { AgentPullRequestEnd } from "../orchestration-v2/AgentPullRequestEnds.ts";
import type { OrchestratorV2 } from "../orchestration-v2/Orchestrator.ts";
import type { ProjectionThreadPullRequests } from "../orchestration-v2/ProjectionStore.ts";

/** One thread watches a pull request, so that a lead and its subagent never work on it together. */
export class PullRequestWatchedBySubagentError extends Schema.TaggedError<PullRequestWatchedBySubagentError>()(
  "PullRequestWatchedBySubagentError",
  { threadId: ThreadId },
) {
  override get message(): string {
    return `Your subagent ${this.threadId} watches this pull request already. It handles failed checks and comments, and each of its results wakes you. Do not watch, poll or change the pull request meanwhile: end your turn.`;
  }
}

type Watcher = Pick<ProjectionThreadPullRequests, "id" | "lineage">;

const subagentParentOf = ({ lineage }: Pick<Watcher, "lineage">) =>
  lineage.relationshipToParent === "subagent" ? lineage.parentThreadId : null;

/**
 * The merges and closes that need no wake: those of the watching thread, and those of the parent of
 * a subagent. A wake would only make the subagent tell its parent what the parent just did.
 */
export const endWatchOf = (
  thread: Watcher,
  agentEnds: ReadonlyMap<ThreadId, ReadonlyMap<string, AgentPullRequestEnd>>,
): AgentPullRequestEnd[] =>
  [thread.id, subagentParentOf(thread)].flatMap((id) =>
    id === null ? [] : [...(agentEnds.get(id)?.values() ?? [])],
  );

/** Whether a merge or close by `threadId` can end a watch of this thread. */
export const ownsWatchOf = (threadId: ThreadId) => (thread: Watcher) =>
  thread.id === threadId || subagentParentOf(thread) === threadId;

type Shell = NonNullable<Effect.Success<ReturnType<OrchestratorV2["Service"]["getThreadShell"]>>>;

/** The thread among a lead and its subagents, other than `thread` itself, that watches already. */
export const findFamilyWatcher = Effect.fnUntraced(function* (
  engine: Pick<OrchestratorV2["Service"], "getThreadShell" | "listAppOwnedChildThreadIds">,
  thread: Watcher,
  isWatching: (other: Shell) => boolean,
) {
  const leadId = subagentParentOf(thread) ?? thread.id;
  // The newest subagent first: a lead asks right after it reported.
  const children = (yield* engine.listAppOwnedChildThreadIds(leadId)).toReversed();
  for (const threadId of [leadId, ...children]) {
    if (threadId === thread.id) continue;
    const other = yield* engine.getThreadShell(threadId);
    if (other !== null && other.deletedAt === null && isWatching(other))
      return { threadId, isSubagentOfCaller: leadId === thread.id };
  }
  return null;
});
