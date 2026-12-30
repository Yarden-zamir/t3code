/**
 * Fork: a subagent watches the pull requests that it opened. Its parent hears each result from it.
 * See `docs/user/subagents.md`.
 */
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2Run,
  OrchestrationV2ServerCommand,
} from "@t3tools/contracts/orchestrationV2";
import type {
  ThreadPullRequestKey,
  ThreadPullRequestLink,
} from "@t3tools/contracts/threadPullRequest";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import type { AgentPullRequestEnd } from "../orchestration-v2/AgentPullRequestEnds.ts";
import type {
  ProjectionStoreV2,
  ProjectionThreadPullRequests,
} from "../orchestration-v2/ProjectionStore.ts";
import {
  cancelledBeforeStart,
  isQuietFollowup,
} from "../orchestration-v2/RestartBackgroundNote.ts";
import { sourceControlDefinitions } from "../sourceControl/sourceControlDefinitions.ts";
import {
  threadPullRequestKeysEqual,
  threadPullRequestsOf,
} from "../sourceControl/threadPullRequests.ts";

/**
 * Why an agent may not watch: its own subagent does, or it works for a thread on another machine
 * (`watcherId` null), which hears only the result of the task and nothing after it.
 */
export class PullRequestWatchRefusedError extends Schema.TaggedError<PullRequestWatchRefusedError>()(
  "PullRequestWatchRefusedError",
  { watcherId: Schema.NullOr(ThreadId) },
) {
  override get message(): string {
    return this.watcherId === null
      ? "You work for a thread on another machine, which would not hear of later changes. Report the pull request and its open checks now, and say that nobody watches it, so that your parent can."
      : `Your subagent ${this.watcherId} watches this pull request already. It handles failed checks and comments, and each of its results wakes you. Do not watch, poll or change the pull request meanwhile: end your turn.`;
  }
}

type Command<Type extends OrchestrationV2ServerCommand["type"]> = Extract<
  OrchestrationV2ServerCommand,
  { readonly type: Type }
>;

/**
 * A wake of a watched pull request is work, also when only a comment came in. Each one has a result
 * of its own, so it never joins the follow-up of an earlier one that still works.
 */
export const isPullRequestWake = ({
  notification,
}: Pick<Command<"message.dispatch">, "notification">) =>
  notification?.source.kind === "monitor" && notification.source.pullRequest !== undefined;

const isDroppedWake = (run: OrchestrationV2Run) =>
  cancelledBeforeStart(run) && run.userMessageId.startsWith("message:pr-watch:");

/** A dropped wake says nothing about the child: its parent did not cancel it. */
export const isLiveFollowup = (run: OrchestrationV2Run) =>
  run.delegatedTaskId !== undefined && !isDroppedWake(run);

/** A follow-up that wakes no parent: a quiet one, or a wake that its watch dropped before it ran. */
export const isQuiet = (
  task: Parameters<typeof isQuietFollowup>[0],
  child: { readonly thread: Parameters<typeof isQuietFollowup>[1] },
  run: OrchestrationV2Run,
) => isQuietFollowup(task, child.thread) || isDroppedWake(run);

/**
 * These take the lock of the parent too: a wake starts a follow-up there, and a new watch must not
 * pass the check of `refuseSecond` at the same time as one of the parent or a sibling.
 */
export const needsParentLock = (
  command: OrchestrationV2ServerCommand,
): command is
  | (Command<"thread.pull-request-watch.sync"> & { readonly wake: object })
  | (Command<"thread.pull-request.watch"> & { readonly watching: true }) =>
  (command.type === "thread.pull-request-watch.sync" && command.wake !== undefined) ||
  (command.type === "thread.pull-request.watch" && command.watching);

type Watcher = Pick<ProjectionThreadPullRequests, "id" | "lineage">;

const subagentParentOf = ({ lineage }: Pick<Watcher, "lineage">) =>
  lineage.relationshipToParent === "subagent" ? lineage.parentThreadId : null;

/**
 * The merges and closes that need no wake: those of the watching thread, and those of the parent of
 * a subagent. A wake would only make the subagent tell its parent what the parent just did. A
 * parent can merge a pull request that is not the subagent's, so it must name the number.
 */
export const endWatchOf = (
  thread: Watcher,
  agentEnds: ReadonlyMap<ThreadId, ReadonlyMap<string, AgentPullRequestEnd>>,
): AgentPullRequestEnd[] =>
  [thread.id, subagentParentOf(thread)].flatMap((id) =>
    [...((id === null ? undefined : agentEnds.get(id))?.values() ?? [])].filter(
      ({ named }) => id === thread.id || named !== "any",
    ),
  );

/** The commands of the parent that `endWatchOf` counts, for a thread that is only known by its id. */
export const parentEndsOf = (
  byThread: ReadonlyMap<ThreadId, ReadonlyMap<string, AgentPullRequestEnd>>,
) =>
  Effect.fnUntraced(function* (
    projections: Pick<ProjectionStoreV2["Service"], "getThread">,
    threadId: ThreadId,
  ) {
    if (byThread.size === 0) return [];
    const thread = yield* projections.getThread(threadId);
    return endWatchOf(thread, new Map([...byThread].filter(([id]) => id !== threadId)));
  });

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

/** One thread watches a pull request, so that a lead and its subagent never work on it together. */
export const refuseSecond = Effect.fnUntraced(function* (
  projections: Pick<ProjectionStoreV2["Service"], "getThreadsWithPullRequests">,
  command: { readonly type: string; readonly watching?: unknown },
  thread: Watcher & { readonly pullRequests?: ReadonlyArray<ThreadPullRequestLink> | undefined },
) {
  if (command.type !== "thread.pull-request.watch" || command.watching !== true) return;
  const target = command as Command<"thread.pull-request.watch">;
  const watcher = familyWatcherOf(
    thread,
    target,
    threadPullRequestsOf(thread).find((link) => threadPullRequestKeysEqual(link, target)),
    yield* projections.getThreadsWithPullRequests(undefined, { watchCandidatesOnly: true }),
  );
  if (watcher !== null)
    return yield* Effect.fail(`Thread ${watcher.threadId} watches this pull request already.`);
});
