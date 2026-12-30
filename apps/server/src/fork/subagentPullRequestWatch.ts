/**
 * Fork: a subagent watches the pull requests that it opened. Its parent hears each result from it.
 * See `docs/user/subagents.md`.
 */
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ServerCommand } from "@t3tools/contracts/orchestrationV2";
import type {
  ThreadPullRequestKey,
  ThreadPullRequestLink,
} from "@t3tools/contracts/threadPullRequest";
import * as Schema from "effect/Schema";

import type { AgentPullRequestEnd } from "../orchestration-v2/AgentPullRequestEnds.ts";
import type { ProjectionThreadPullRequests } from "../orchestration-v2/ProjectionStore.ts";
import { sourceControlDefinitions } from "../sourceControl/sourceControlDefinitions.ts";
import {
  threadPullRequestKeysEqual,
  threadPullRequestsOf,
} from "../sourceControl/threadPullRequests.ts";

/** One thread watches a pull request, so that a lead and its subagent never work on it together. */
export class PullRequestWatchedBySubagentError extends Schema.TaggedError<PullRequestWatchedBySubagentError>()(
  "PullRequestWatchedBySubagentError",
  { threadId: ThreadId },
) {
  override get message(): string {
    return `Your subagent ${this.threadId} watches this pull request already. It handles failed checks and comments, and each of its results wakes you. Do not watch, poll or change the pull request meanwhile: end your turn.`;
  }
}

type Command<Type extends OrchestrationV2ServerCommand["type"]> = Extract<
  OrchestrationV2ServerCommand,
  { readonly type: Type }
>;

/** A wake of a watched pull request is work, also when only a comment came in. */
export const isPullRequestWake = ({
  notification,
}: Pick<Command<"message.dispatch">, "notification">) =>
  notification?.source.kind === "monitor" && notification.source.pullRequest !== undefined;

/** Its wake starts a follow-up in the same dispatch. */
export const syncsPullRequestWake = (
  command: OrchestrationV2ServerCommand,
): command is Command<"thread.pull-request-watch.sync"> & { readonly wake: object } =>
  command.type === "thread.pull-request-watch.sync" && command.wake !== undefined;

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

/** A link made before a repository rename keeps the old name, while its URL names the new one. */
const namesOf = (link: ThreadPullRequestLink): ReadonlyArray<ThreadPullRequestKey> => {
  const named = sourceControlDefinitions.parseChangeRequestUrl(link.url)?.link;
  return named === undefined ? [link] : [link, named];
};

/** The parent, sibling subagent or own subagent of `thread` that watches the pull request already. */
export const familyWatcherOf = (
  thread: Watcher,
  target: ThreadPullRequestKey,
  linked: ThreadPullRequestLink | undefined,
  candidates: ReadonlyArray<ProjectionThreadPullRequests>,
) => {
  const parentId = subagentParentOf(thread);
  const names = [target, ...(linked === undefined ? [] : namesOf(linked))];
  const watcher = candidates.find((other) => {
    if (other.id === thread.id) return false;
    const otherParentId = subagentParentOf(other);
    return (
      (otherParentId === thread.id ||
        (parentId !== null && (other.id === parentId || otherParentId === parentId))) &&
      threadPullRequestsOf(other).some(
        (link) =>
          link.watch !== undefined &&
          link.source !== "stack-dismissed" &&
          namesOf(link).some((name) => names.some((own) => threadPullRequestKeysEqual(name, own))),
      )
    );
  });
  return watcher === undefined
    ? null
    : { threadId: watcher.id, isSubagentOfCaller: subagentParentOf(watcher) === thread.id };
};
