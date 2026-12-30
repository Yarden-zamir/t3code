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
  OrchestrationV2Subagent,
} from "@t3tools/contracts/orchestrationV2";
import type {
  ThreadPullRequestKey,
  ThreadPullRequestLink,
} from "@t3tools/contracts/threadPullRequest";
import type { KeyedLock } from "@t3tools/shared/KeyedLock";
import { commandIndicatesFailure } from "@t3tools/shared/toolOutput";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import type { AgentPullRequestEnd } from "../orchestration-v2/AgentPullRequestEnds.ts";
import { forkParentCancelledChild } from "../orchestration-v2/forkDelegatedWork.ts";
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
      : `Your subagent ${this.watcherId} watches this pull request already. It handles failed checks and comments, and each of its results wakes you. Do not watch, poll or change the pull request meanwhile: end your turn.`;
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
 * Whether the lead cancelled this child, so that the child's own wakes report nothing. The newest
 * task decides: the open follow-up that the wake belongs to, else the original. When a cancelled
 * child got new work since, that work decides, also after it ended.
 */
export const leadCancelledChild = Effect.fnUntraced(function* (
  projections: Pick<Projections, "getThreadRecords">,
  child: Pick<OrchestrationV2AppThread, "id" | "forkedFrom" | "lineage">,
  wakeRunId: OrchestrationV2Run["id"],
  tasks: {
    readonly known: ReadonlyArray<OrchestrationV2Subagent>;
    readonly followups: ReadonlyArray<OrchestrationV2Subagent>;
    readonly latestFollowupId: OrchestrationV2Subagent["id"] | undefined;
  },
) {
  const { known, followups, latestFollowupId } = tasks;
  const parentThreadId = child.lineage.parentThreadId;
  if (parentThreadId === null) return false;
  const readTasks = (subagentIds: ReadonlyArray<OrchestrationV2Subagent["id"]>) =>
    projections
      .getThreadRecords(parentThreadId, ["subagents"], { subagentIds })
      .pipe(Effect.map(({ subagents }) => subagents));
  if (latestFollowupId !== undefined) {
    const latest = [...known, ...followups].filter((task) => task.id === latestFollowupId);
    return forkParentCancelledChild(
      [...known, ...(latest.length > 0 ? latest : yield* readTasks([latestFollowupId]))],
      child.id,
    );
  }
  if (!forkParentCancelledChild(known, child.id)) return false;
  const { runs } = yield* projections.getThreadRecords(child.id, ["runs"]);
  const taskIds = new Set(
    runs
      .filter((run) => run.id !== wakeRunId && isLiveFollowup(run))
      .toSorted((a, b) => b.ordinal - a.ordinal)
      .map((run) => run.delegatedTaskId!),
  );
  if (taskIds.size === 0) return true;
  const byId = new Map((yield* readTasks([...taskIds])).map((task) => [task.id, task]));
  // A message of another agent says nothing about whether the lead wants reports again.
  const newest = [...taskIds]
    .flatMap((id) => byId.get(id) ?? [])
    .find((task) => !isQuietFollowup(task, child));
  return newest?.completionDelivery?.state === "disposed" || newest === undefined;
});

const leadIdOf = ({ lineage }: Pick<Watcher, "lineage">) =>
  lineage.relationshipToParent === "subagent" ? lineage.parentThreadId : null;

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
 * Nobody hears the results of a watch once a lead was archived or settled. A watch that starts later
 * belongs to a person who went on with the subagent itself, so it stays.
 */
const leftSince = (leads: ReadonlyArray<OrchestrationV2AppThread>, startedAt: string) =>
  leads.some((lead) => {
    const leftAt = lead.archivedAt ?? lead.settledAt;
    return leftAt !== null && DateTime.toEpochMillis(leftAt) >= Date.parse(startedAt);
  });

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

/** The end of a pull request as the host tells it. */
interface HostEnd {
  readonly state: string;
  readonly mergedAt?: string | null;
  readonly closedAt?: string | null;
}

/** A command that ended before this server started, which no event tells about. */
interface PastEnd extends AgentPullRequestEnd {
  readonly startedAt: number;
  readonly completedAt: number;
}

/** The clocks of the host and this machine can differ this much. */
const CLOCK_SKEW_MS = 60_000;

const endedDuring = ({ startedAt, completedAt }: PastEnd, { mergedAt, closedAt }: HostEnd) => {
  const at = Date.parse(mergedAt ?? closedAt ?? "");
  return at >= startedAt - CLOCK_SKEW_MS && at <= completedAt + CLOCK_SKEW_MS;
};

/**
 * A running command of a lead always counts, as its end reads the pull request again. Later it must
 * name the number, except `pull_request_merge`: that ended the exact watch itself
 * (`makeEndSubagentWatches`), so an equal number is a pull request of another repository.
 */
export const endsWatch =
  (threadId: ThreadId) =>
  (leadId: ThreadId, { named, succeeded, byTool }: AgentPullRequestEnd) =>
    leadId === threadId || !succeeded || (named !== "any" && byTool !== true);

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

/** The successful merge and close commands of the newest runs, for a server that just started. */
const readPastEnds = Effect.fnUntraced(function* (
  projections: Pick<Projections, "getThreadRecords">,
  threadId: ThreadId,
) {
  const { runs } = yield* projections.getThreadRecords(threadId, ["runs"], { latestRunLimit: 3 });
  if (runs.length === 0) return [];
  const { turnItems } = yield* projections.getThreadRecords(threadId, ["turnItems"], {
    turnItemRunIds: runs.map((run) => run.id),
    turnItemTypes: ["command_execution"],
    turnItemStatuses: ["completed"],
  });
  return turnItems.flatMap((item): ReadonlyArray<PastEnd> => {
    if (
      item.type !== "command_execution" ||
      item.completedAt === null ||
      !isChangeRequestCloseCommand(item.input) ||
      commandIndicatesFailure(item)
    )
      return [];
    const completedAt = DateTime.toEpochMillis(item.completedAt);
    return [
      {
        named: changeRequestsClosedBy(item.input),
        succeeded: true,
        startedAt: item.startedAt === null ? completedAt : DateTime.toEpochMillis(item.startedAt),
        completedAt,
      },
    ];
  });
});

/**
 * The projections of the watch reactor. It reads the leads with each watching thread, and shows a
 * watch whose lead left as one of a settled thread, which the reactor ends without a wake.
 */
export const watchProjections = Effect.gen(function* () {
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const bootedAt = yield* Clock.currentTimeMillis;
  const leadIds = new Map<ThreadId, ReadonlyArray<ThreadId>>();
  const pastEnds = new Map<ThreadId, ReadonlyArray<PastEnd>>();
  const familyOf = (threadId: ThreadId) => [threadId, ...(leadIds.get(threadId) ?? [])];

  const getThreadsWithPullRequests: Projections["getThreadsWithPullRequests"] = Effect.fnUntraced(
    function* (...args) {
      const threads = yield* projections.getThreadsWithPullRequests(...args);
      const read = yield* Effect.forEach(threads, (thread) =>
        Effect.gen(function* () {
          const watches = (thread.pullRequests ?? []).flatMap((link) => link.watch ?? []);
          if (watches.length === 0) return [thread];
          const leads = yield* leadsOf(projections, thread);
          leadIds.set(
            thread.id,
            leads.map(({ id }) => id),
          );
          if (watches.some((watch) => Date.parse(watch.startedAt) < bootedAt)) {
            for (const id of familyOf(thread.id))
              if (!pastEnds.has(id)) pastEnds.set(id, yield* readPastEnds(projections, id));
          }
          const isLeft = ({ watch }: ThreadPullRequestLink) =>
            watch !== undefined && leftSince(leads, watch.startedAt);
          const left = (thread.pullRequests ?? []).filter(isLeft);
          return left.length === 0
            ? [thread]
            : [
                { ...thread, settledOverride: "settled" as const, pullRequests: left },
                {
                  ...thread,
                  pullRequests: (thread.pullRequests ?? []).filter((link) => !isLeft(link)),
                },
              ];
        }),
      );
      return read.flat();
    },
  );

  return {
    getThreadsWithPullRequests,
    /** The commands that `endsWatch` counts, and those from before a restart that ended it. */
    endsOf: (
      {
        thread: { id },
        link: { number },
      }: {
        readonly thread: Pick<Watcher, "id">;
        readonly link: Pick<ThreadPullRequestKey, "number">;
      },
      byThread: ReadonlyMap<ThreadId, ReadonlyMap<string, AgentPullRequestEnd>>,
      hostEnd: HostEnd,
    ): ReadonlyArray<AgentPullRequestEnd> =>
      familyOf(id).flatMap((ownerId) =>
        [
          ...(byThread.get(ownerId)?.values() ?? []),
          ...(pastEnds.get(ownerId) ?? []).filter((end) => endedDuring(end, hostEnd)),
        ].filter(
          (end) => endsWatch(id)(ownerId, end) && (end.named === "any" || end.named.has(number)),
        ),
      ),
    /** Whether a merge or close by `threadId`, or its archive, can end a watch of this thread. */
    ownedBy:
      (threadId: ThreadId) =>
      ({ id }: Pick<Watcher, "id">) =>
        familyOf(id).includes(threadId),
  };
});

/** A lead left, so the watches below it end now and not with the next sweep. */
export const leadLeft = ({ type }: OrchestrationV2DomainEvent) =>
  type === "thread.archived" || type === "thread.settled";

/** Settling a lead ends the watches below it, so it settles by itself only after they ended. */
export const withoutWatchedLeads =
  (projections: Pick<Projections, "findThread" | "getThreadsWithPullRequests">) =>
  <Thread extends { readonly id: ThreadId }>(threads: ReadonlyArray<Thread>) =>
    Effect.gen(function* () {
      if (threads.length === 0) return threads;
      const watchers = yield* projections.getThreadsWithPullRequests(undefined, {
        watchCandidatesOnly: true,
      });
      const leads = yield* Effect.forEach(
        watchers.filter(
          (thread) =>
            leadIdOf(thread) !== null && thread.pullRequests?.some((link) => link.watch) === true,
        ),
        (thread) => leadsOf(projections, thread),
      );
      const held = new Set(leads.flat().map(({ id }) => id));
      return held.size === 0 ? threads : threads.filter(({ id }) => !held.has(id));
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
  const outermost = (yield* leadsOf(projections, thread)).at(-1)?.id ?? thread.id;
  for (const watcher of watchers) {
    const leads = yield* leadsOf(projections, watcher);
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
  return yield* Effect.filter(watchers, ({ thread }) =>
    Effect.map(leadsOf(projections, thread), (leads) => leads.some((lead) => lead.id === leadId)),
  );
});
