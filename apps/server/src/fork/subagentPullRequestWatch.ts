/**
 * Fork: a subagent watches the pull requests that it opened. Its lead, the thread that it works for,
 * hears each result from it. A lead can be a subagent itself, so each rule here counts every lead up
 * to the outermost one. See `docs/user/subagents.md`.
 */
import { MessageId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2AppThread,
  OrchestrationV2DomainEvent,
  OrchestrationV2Run,
  OrchestrationV2ServerCommand,
  OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import type {
  ThreadPullRequestKey,
  ThreadPullRequestLink,
} from "@t3tools/contracts/threadPullRequest";
import type { KeyedLock } from "@t3tools/shared/KeyedLock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import type { AgentPullRequestEnd } from "../orchestration-v2/AgentPullRequestEnds.ts";
import {
  forkIsChildWake,
  forkParentCancelledChild,
} from "../orchestration-v2/forkDelegatedWork.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import {
  cancelledBeforeStart,
  isQuietFollowup,
} from "../orchestration-v2/RestartBackgroundNote.ts";
import { pullRequestWakeMessagePrefix } from "../orchestration-v2/pullRequestWatch.ts";
import {
  changeRequestsClosedBy,
  isChangeRequestCloseCommand,
  sourceControlDefinitions,
} from "../sourceControl/sourceControlDefinitions.ts";
import {
  normalizeThreadPullRequestKey,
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
      : `Your subagent ${this.watcherId} watches this pull request already. It handles failed checks and comments, and its results come to you, through the subagents in between if there are any. Do not watch, poll or change the pull request meanwhile: end your turn.`;
  }
}

type Command<Type extends OrchestrationV2ServerCommand["type"]> = Extract<
  OrchestrationV2ServerCommand,
  { readonly type: Type }
>;
type Projections = ProjectionStore.ProjectionStoreV2["Service"];
type Watcher = Pick<ProjectionStore.ProjectionThreadPullRequests, "id" | "lineage">;

/**
 * A wake of a watched pull request is work, also when only a comment came in. Each one has a result
 * of its own, so it never joins the follow-up of an earlier one that still works.
 */
export const isPullRequestWake = ({
  notification,
}: Pick<Command<"message.dispatch">, "notification">) =>
  notification?.source.kind === "monitor" && notification.source.pullRequest !== undefined;

/** The ID names the pull request, so that the end of the watch can drop a wake that still waits. */
export const wakeMessageId = (link: ThreadPullRequestKey, uuid: string) =>
  MessageId.make(`${pullRequestWakeMessagePrefix(normalizeThreadPullRequestKey(link))}${uuid}`);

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
 * Whether the lead stopped listening, so that the child's own wakes report nothing. Its newest task
 * decides, open or finished. A message of another agent and a wake that its watch dropped are no
 * work that the lead gave or cancelled.
 */
export const leadIgnores = Effect.fnUntraced(function* (
  projections: Pick<Projections, "getThreadRecords">,
  child: Pick<OrchestrationV2AppThread, "id" | "forkedFrom" | "lineage">,
  command: Command<"message.dispatch">,
) {
  const { parentThreadId } = child.lineage;
  if (!forkIsChildWake(command) || parentThreadId === null) return false;
  const { subagents } = yield* projections.getThreadRecords(parentThreadId, ["subagents"], {
    subagentChildThreadIds: [child.id],
  });
  const { runs } = yield* projections.getThreadRecords(child.id, ["runs"], {
    runStatuses: ["cancelled"],
  });
  const dropped = new Set(runs.filter(isDroppedWake).map((run) => run.delegatedTaskId));
  return forkParentCancelledChild(
    subagents.filter((task) => !isQuietFollowup(task, child) && !dropped.has(task.id)),
    child.id,
  );
});

const leadIdOf = ({ lineage }: Pick<Watcher, "lineage">) =>
  lineage.relationshipToParent === "subagent" ? lineage.parentThreadId : null;

/** Reads each lead once for a whole pass, however many subagents it has. */
const readOnce = ({ findThread }: Pick<Projections, "findThread">) => {
  const read = new Map<ThreadId, OrchestrationV2AppThread | null>();
  return {
    findThread: Effect.fnUntraced(function* (id: ThreadId) {
      const known = read.get(id);
      if (known !== undefined) return known;
      const thread = yield* findThread(id);
      read.set(id, thread);
      return thread;
    }),
  };
};

/** The threads that a subagent works for, nearest first. Lineage never changes, so no lock is needed. */
const leadsOf = Effect.fnUntraced(function* (
  projections: Pick<Projections, "findThread">,
  thread: Pick<Watcher, "lineage">,
) {
  const leads: Array<OrchestrationV2AppThread> = [];
  for (let id = leadIdOf(thread); id !== null && leads.every((lead) => lead.id !== id);) {
    const lead: OrchestrationV2AppThread | null = yield* projections.findThread(id);
    if (lead === null) break;
    leads.push(lead);
    id = leadIdOf(lead);
  }
  return leads;
});

/**
 * Holds the lock of every lead, outermost first as the orchestrator orders locks, for a wake and for
 * a new watch. Both race with a lead that archives, settles or watches itself.
 */
export const leadLocks = Effect.fnUntraced(function* (
  projections: Pick<Projections, "findThread">,
  { withLock }: Pick<KeyedLock<ThreadId>, "withLock">,
  command: OrchestrationV2ServerCommand,
) {
  const thread =
    (command.type === "thread.pull-request-watch.sync" && command.wake !== undefined) ||
    (command.type === "thread.pull-request.watch" && command.watching)
      ? yield* projections.findThread(command.threadId)
      : null;
  const leads = thread === null ? [] : yield* leadsOf(projections, thread);
  return <A, E, R>(dispatch: Effect.Effect<A, E, R>) =>
    leads.reduce((locked, lead) => withLock(lead.id, locked), dispatch);
});

/** When a thread was archived or settled, if it still is. */
const leftAtOf = ({
  archivedAt,
  settledAt,
}: Pick<OrchestrationV2AppThread, "archivedAt" | "settledAt">) => {
  const at = archivedAt ?? settledAt;
  return at === null ? -Infinity : DateTime.toEpochMillis(at);
};

/**
 * Nobody hears the results of a watch once a lead was archived or settled. A watch that starts later
 * stays, because a person went on with the subagent itself.
 */
const leftSince = (
  leads: ReadonlyArray<OrchestrationV2AppThread>,
  startedAt: string,
  leftAt: (lead: OrchestrationV2AppThread) => number = leftAtOf,
) => leads.some((lead) => leftAt(lead) >= Date.parse(startedAt));

/** Read under the locks of the leads, so that a wake never starts work after a lead left. */
export const leadGone = Effect.fnUntraced(function* (
  projections: Pick<Projections, "findThread">,
  thread: Watcher,
  { wake, startedAt, others = [] }: Command<"thread.pull-request-watch.sync">,
) {
  if (wake === undefined) return false;
  const leads = yield* leadsOf(projections, thread);
  return [startedAt, ...others.map((other) => other.startedAt)].some((at) => leftSince(leads, at));
});

/**
 * What a queued wake may still tell when it starts: without the watches, ended ones too, whose lead
 * left since. The orchestrator drops a wake, or its part, for a pull request without its watch.
 */
export const heardWatches = Effect.fnUntraced(function* (
  projections: Pick<Projections, "findThread">,
  thread: OrchestrationV2AppThread,
) {
  const leads = yield* leadsOf(projections, thread);
  const isHeard = ({ watch, endedWatch }: ThreadPullRequestLink) =>
    !leftSince(leads, (watch ?? endedWatch)?.startedAt ?? "");
  return <Projection extends { readonly thread: OrchestrationV2AppThread }>(
    projection: Projection,
  ): Projection => ({
    ...projection,
    thread: {
      ...projection.thread,
      pullRequests: threadPullRequestsOf(projection.thread).filter(isHeard),
    },
  });
});

export const shellCommandOf = (item: OrchestrationV2TurnItem) =>
  item.type === "command_execution" ? item.input : undefined;

/** Whether a shell command surely merges or closes this pull request, whatever checkout it runs in. */
const namesPullRequest = (command: string, link: ThreadPullRequestLink) =>
  command.split(/[;&|\n]/u).some((part) => {
    if (!isChangeRequestCloseCommand(part)) return false;
    const named = changeRequestsClosedBy(part);
    if (named === "any" || !named.has(link.number)) return false;
    const words: ReadonlyArray<string> = part.toLowerCase().match(/[^\s"'=]+/gu) ?? [];
    return words.some(
      (word, index) =>
        word === link.url.toLowerCase() ||
        (["-r", "--repo"].includes(words[index - 1] ?? "") &&
          namesOf(link).some(({ host, repository }) =>
            [repository, `${host}/${repository}`].includes(word),
          )),
    );
  });

/**
 * Whether a command ends this watch without a wake. A thread's own command does, as upstream has it.
 * One of a lead must be sure, since an extra wake costs less than lost news. While it runs, the news
 * waits, as its end reads again. `pull_request_merge` ends the exact watch itself.
 */
export const endsWatch = (
  { named, succeeded, command }: AgentPullRequestEnd,
  link: ThreadPullRequestLink,
  own: boolean,
) =>
  (named === "any" || named.has(link.number)) &&
  (own || !succeeded || (command !== undefined && namesPullRequest(command, link)));

/** The commands of the leads, for a thread that is only known by its id. It sleeps on a sure end only. */
export const parentEndsOf = (
  byThread: ReadonlyMap<ThreadId, ReadonlyMap<string, AgentPullRequestEnd>>,
) =>
  Effect.fnUntraced(function* (
    projections: Pick<Projections, "findThread">,
    threadId: ThreadId,
  ): Effect.fn.Return<Array<AgentPullRequestEnd>, ProjectionStore.ProjectionStoreV2Error> {
    if (byThread.size === 0) return [];
    const thread = yield* projections.findThread(threadId);
    const leads = thread === null ? [] : yield* leadsOf(projections, thread);
    return leads.flatMap(({ id }) =>
      [...(byThread.get(id)?.values() ?? [])].filter(({ named }) => named !== "any"),
    );
  });

/**
 * The projections of the watch reactor. It reads the leads with each watching thread, and shows a
 * watch whose lead left as one of a settled thread, which the reactor ends without a wake.
 */
export const watchProjections = Effect.gen(function* () {
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const leadIds = new Map<ThreadId, ReadonlyArray<ThreadId>>();
  // From the events, so that a lead that came back at once still counts as gone in between.
  const leftAt = new Map<ThreadId, number>();
  const lastLeftAt = (lead: OrchestrationV2AppThread) =>
    Math.max(leftAtOf(lead), leftAt.get(lead.id) ?? -Infinity);
  const familyOf = (threadId: ThreadId) => [threadId, ...(leadIds.get(threadId) ?? [])];

  const getThreadsWithPullRequests: Projections["getThreadsWithPullRequests"] = Effect.fnUntraced(
    function* (...args) {
      const threads = yield* projections.getThreadsWithPullRequests(...args);
      const once = readOnce(projections);
      const read = yield* Effect.forEach(threads, (thread) =>
        Effect.gen(function* () {
          const links = threadPullRequestsOf(thread);
          if (!links.some((link) => link.watch !== undefined)) return [thread];
          const leads = yield* leadsOf(once, thread);
          leadIds.set(
            thread.id,
            leads.map(({ id }) => id),
          );
          const isLeft = ({ watch }: ThreadPullRequestLink) =>
            watch !== undefined && leftSince(leads, watch.startedAt, lastLeftAt);
          const left = links.filter(isLeft);
          return left.length === 0
            ? [thread]
            : [
                { ...thread, settledOverride: "settled" as const, pullRequests: left },
                { ...thread, pullRequests: links.filter((link) => !isLeft(link)) },
              ];
        }),
      );
      return read.flat();
    },
  );

  return {
    getThreadsWithPullRequests,
    /** The commands of the thread and its leads that end this watch without a wake. */
    endsOf: (
      {
        thread,
        link,
      }: { readonly thread: Pick<Watcher, "id">; readonly link: ThreadPullRequestLink },
      byThread: ReadonlyMap<ThreadId, ReadonlyMap<string, AgentPullRequestEnd>>,
    ): ReadonlyArray<AgentPullRequestEnd> =>
      familyOf(thread.id).flatMap((id) =>
        [...(byThread.get(id)?.values() ?? [])].filter((end) =>
          endsWatch(end, link, id === thread.id),
        ),
      ),
    /** Whether a merge or close by `threadId`, or its archive, can end a watch of this thread. */
    ownedBy:
      (threadId: ThreadId) =>
      ({ id }: Pick<Watcher, "id">) =>
        familyOf(id).includes(threadId),
    /** Whether a lead left, so that the watches below it end now and not with the next sweep. */
    leadLeft: (event: OrchestrationV2DomainEvent) => {
      if (event.type !== "thread.archived" && event.type !== "thread.settled") return false;
      leftAt.set(event.threadId, leftAtOf(event.payload));
      return true;
    },
  };
});

/** The threads that subagents watch for. With `only`, it looks at the family of that thread alone. */
const watchedLeads = Effect.fnUntraced(function* (
  projections: Pick<
    Projections,
    "findThread" | "getThreadsWithPullRequests" | "listLiveNestedThreads"
  >,
  only?: ThreadId,
) {
  const family =
    only === undefined
      ? undefined
      : new Set((yield* projections.listLiveNestedThreads(only)).map(({ threadId }) => threadId));
  if (family?.size === 0) return new Set<ThreadId>();
  const watchers = yield* projections.getThreadsWithPullRequests(undefined, {
    watchCandidatesOnly: true,
  });
  const once = readOnce(projections);
  const leads = yield* Effect.forEach(
    watchers.filter(
      (thread) =>
        family?.has(thread.id) !== false &&
        thread.pullRequests?.some((link) => link.watch !== undefined) === true,
    ),
    (thread) => leadsOf(once, thread),
  );
  return new Set(leads.flat().map(({ id }) => id));
});

/** Settling a lead ends the watches below it, so it settles by itself only after they ended. */
export const withoutWatchedLeads =
  (projections: Parameters<typeof watchedLeads>[0]) =>
  <Thread extends { readonly id: ThreadId }>(threads: ReadonlyArray<Thread>) =>
    Effect.gen(function* () {
      if (threads.length === 0) return threads;
      const held = yield* watchedLeads(
        projections,
        threads.length === 1 ? threads[0]!.id : undefined,
      );
      return threads.filter(({ id }) => !held.has(id));
    });

/** Checked again under the lock of the lead, which a new watch below it takes too. */
export const refuseWatched = Effect.fnUntraced(function* (
  projections: Parameters<typeof watchedLeads>[0],
  { threadId }: { readonly threadId: ThreadId },
) {
  if ((yield* watchedLeads(projections, threadId)).has(threadId))
    return yield* Effect.fail(`A subagent of thread ${threadId} watches a pull request.`);
});

/** A link made before a repository rename keeps the old name, while its URL names the new one. */
const namesOf = (link: ThreadPullRequestLink): ReadonlyArray<ThreadPullRequestKey> => {
  const named = sourceControlDefinitions.parseChangeRequestUrl(link.url)?.link;
  return named === undefined ? [link] : [link, named];
};

const watchesOf = (
  thread: Pick<ProjectionStore.ProjectionThreadPullRequests, "pullRequests">,
  names: ReadonlyArray<ThreadPullRequestKey>,
) =>
  threadPullRequestsOf(thread).filter(
    (link) =>
      link.watch !== undefined &&
      link.source !== "stack-dismissed" &&
      namesOf(link).some((name) => names.some((own) => threadPullRequestKeysEqual(name, own))),
  );

/** The thread that watches the pull request already, among all that work for the same outermost lead. */
export const familyWatcherOf = Effect.fnUntraced(function* (
  projections: Pick<Projections, "findThread" | "getThreadsWithPullRequests">,
  thread: Watcher,
  target: ThreadPullRequestKey,
  linked: ThreadPullRequestLink | undefined,
) {
  const names = [target, ...(linked === undefined ? [] : namesOf(linked))];
  const watchers = (yield* projections.getThreadsWithPullRequests(undefined, {
    watchCandidatesOnly: true,
  })).filter((other) => other.id !== thread.id && watchesOf(other, names).length > 0);
  if (watchers.length === 0) return null;
  const once = readOnce(projections);
  const outermost = (yield* leadsOf(once, thread)).at(-1)?.id ?? thread.id;
  for (const watcher of watchers) {
    const leads = yield* leadsOf(once, watcher);
    if ((leads.at(-1)?.id ?? watcher.id) !== outermost) continue;
    return {
      threadId: watcher.id,
      isSubagentOfCaller: leads.some((lead) => lead.id === thread.id),
    };
  }
  return null;
});

/** One thread watches a pull request, so that a lead and its subagent never work on it together. */
export const refuseSecond = Effect.fnUntraced(function* (
  projections: Pick<Projections, "findThread" | "getThreadsWithPullRequests">,
  command: { readonly type: string; readonly watching?: unknown },
  thread: Watcher & { readonly pullRequests?: ReadonlyArray<ThreadPullRequestLink> | undefined },
) {
  if (command.type !== "thread.pull-request.watch" || command.watching !== true) return;
  const target = command as Command<"thread.pull-request.watch">;
  // The read of the host took a while, and the lead left meanwhile.
  if (
    target.askedAt !== undefined &&
    leftSince(yield* leadsOf(projections, thread), target.askedAt)
  )
    return yield* Effect.fail("The thread that this subagent works for was archived or settled.");
  const watcher = yield* familyWatcherOf(
    projections,
    thread,
    target,
    threadPullRequestsOf(thread).find((link) => threadPullRequestKeysEqual(link, target)),
  );
  if (watcher !== null)
    return yield* Effect.fail(`Thread ${watcher.threadId} watches this pull request already.`);
});

/** The watches of the subagents of `leadId` on these pull requests. */
export const subagentWatchesOf = Effect.fnUntraced(function* (
  projections: Pick<Projections, "findThread" | "getThreadsWithPullRequests">,
  leadId: ThreadId,
  pullRequests: ReadonlyArray<ThreadPullRequestKey>,
) {
  const watchers = (yield* projections.getThreadsWithPullRequests(undefined, {
    watchCandidatesOnly: true,
  })).flatMap((thread) => {
    const links = watchesOf(thread, pullRequests);
    return links.length === 0 ? [] : [{ thread, links }];
  });
  const once = readOnce(projections);
  return yield* Effect.filter(watchers, ({ thread }) =>
    Effect.map(leadsOf(once, thread), (leads) => leads.some((lead) => lead.id === leadId)),
  );
});
