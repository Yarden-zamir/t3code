/**
 * Fork: a subagent watches the pull requests that it opened. Its lead, the thread that it works for,
 * hears each result from it. A lead can be a subagent itself, so each rule here counts every lead up
 * to the outermost one. See `docs/user/subagents.md`.
 */
import { MessageId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2AppThread,
  OrchestrationV2Run,
  OrchestrationV2ServerCommand,
} from "@t3tools/contracts/orchestrationV2";
import type {
  ThreadPullRequestKey,
  ThreadPullRequestLink,
  ThreadPullRequestWatch,
} from "@t3tools/contracts/threadPullRequest";
import type { KeyedLock } from "@t3tools/shared/KeyedLock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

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
import { sourceControlDefinitions } from "../sourceControl/sourceControlDefinitions.ts";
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

/**
 * Nobody hears the results of a watch while a lead above it is archived or settled. A watch that
 * starts after that stays, because a person went on with the subagent itself.
 */
const isUnheard = (
  leads: ReadonlyArray<OrchestrationV2AppThread>,
  watch: Pick<ThreadPullRequestWatch, "startedAt"> | undefined,
) =>
  watch !== undefined &&
  leads.some(({ archivedAt, settledAt }) => {
    const leftAt = archivedAt ?? settledAt;
    return leftAt !== null && DateTime.toEpochMillis(leftAt) >= Date.parse(watch.startedAt);
  });

/** Read under the locks of the leads, so that a wake never starts work after a lead left. */
export const leadGone = Effect.fnUntraced(function* (
  projections: Pick<Projections, "findThread">,
  thread: Watcher,
  command: Command<"thread.pull-request-watch.sync">,
) {
  if (command.wake === undefined) return false;
  const leads = yield* leadsOf(projections, thread);
  return [command, ...(command.others ?? [])].some((watch) => isUnheard(leads, watch));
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
    !isUnheard(leads, watch ?? endedWatch);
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

/**
 * The projections of the watch reactor: a watch that nobody hears looks like one of a settled
 * thread, which each pass ends without a wake.
 */
export const watchProjections = Effect.map(ProjectionStore.ProjectionStoreV2, (projections) => ({
  getThreadsWithPullRequests: Effect.fnUntraced(function* (
    ...args: Parameters<Projections["getThreadsWithPullRequests"]>
  ) {
    const once = readOnce(projections);
    const threads = yield* projections.getThreadsWithPullRequests(...args);
    const read = yield* Effect.forEach(threads, (thread) =>
      Effect.gen(function* () {
        const links = threadPullRequestsOf(thread);
        if (!links.some((link) => link.watch !== undefined)) return [thread];
        const leads = yield* leadsOf(once, thread);
        const unheard = links.filter((link) => isUnheard(leads, link.watch));
        if (unheard.length === 0) return [thread];
        return [
          { ...thread, settledOverride: "settled" as const, pullRequests: unheard },
          { ...thread, pullRequests: links.filter((link) => !unheard.includes(link)) },
        ];
      }),
    );
    return read.flat();
  }),
}));

type SettlementReads = Pick<
  Projections,
  "findThread" | "getThreadsWithPullRequests" | "listAppOwnedChildThreadIds"
>;

const watchingThreads = (projections: SettlementReads) =>
  projections
    .getThreadsWithPullRequests(undefined, { watchCandidatesOnly: true })
    .pipe(
      Effect.map((threads) =>
        threads.filter((thread) => thread.pullRequests?.some((link) => link.watch !== undefined)),
      ),
    );

/** Whether a subagent below this thread watches. A thread without subagents costs one small read. */
const isWatchedLead = Effect.fnUntraced(function* (
  projections: SettlementReads,
  threadId: ThreadId,
) {
  const below = new Set<ThreadId>([threadId]);
  // A set also visits what is added on the way.
  for (const id of below)
    for (const childId of yield* projections.listAppOwnedChildThreadIds(id)) below.add(childId);
  if (below.size === 1) return false;
  return (yield* watchingThreads(projections)).some(({ id }) => id !== threadId && below.has(id));
});

/** Settling a lead ends the watches below it, so it settles by itself only after they ended. */
export const withoutWatchedLeads =
  (projections: SettlementReads) =>
  <Thread extends { readonly id: ThreadId }>(threads: ReadonlyArray<Thread>) =>
    Effect.gen(function* () {
      const [first, ...rest] = threads;
      if (first === undefined) return threads;
      if (rest.length === 0) return (yield* isWatchedLead(projections, first.id)) ? [] : threads;
      const once = readOnce(projections);
      const leads = yield* Effect.forEach(yield* watchingThreads(projections), (thread) =>
        leadsOf(once, thread),
      );
      const held = new Set(leads.flat().map(({ id }) => id));
      return threads.filter(({ id }) => !held.has(id));
    });

/** Checked again under the lock of the lead, which a new watch below it takes too. */
export const refuseWatched = Effect.fnUntraced(function* (
  projections: SettlementReads,
  { threadId }: { readonly threadId: ThreadId },
) {
  if (yield* isWatchedLead(projections, threadId))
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

export const makeFindWatcher = Effect.map(
  ProjectionStore.ProjectionStoreV2,
  (projections) =>
    <E>(
      Failure: new (props: { readonly cause: unknown }) => E,
      thread: Watcher,
      target: ThreadPullRequestKey,
      linked: ThreadPullRequestLink | undefined,
    ) =>
      familyWatcherOf(projections, thread, target, linked).pipe(
        Effect.mapError((cause) => new Failure({ cause })),
      ),
);

/** One thread watches a pull request, so that a lead and its subagent never work on it together. */
export const refuseSecond = Effect.fnUntraced(function* (
  projections: Pick<Projections, "findThread" | "getThreadsWithPullRequests">,
  command: { readonly type: string; readonly watching?: unknown },
  thread: Watcher & { readonly pullRequests?: ReadonlyArray<ThreadPullRequestLink> | undefined },
) {
  if (command.type !== "thread.pull-request.watch" || command.watching !== true) return;
  const target = command as Command<"thread.pull-request.watch">;
  // Nobody would hear an agent's watch. A person may still go on with the subagent itself.
  if (
    target.link?.source === "agent" &&
    (yield* leadsOf(projections, thread)).some((lead) => lead.archivedAt ?? lead.settledAt)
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
