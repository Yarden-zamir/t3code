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
} from "@t3tools/contracts/threadPullRequest";
import type { KeyedLock } from "@t3tools/shared/KeyedLock";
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
  threadPullRequestKeyOf,
  threadPullRequestKeysEqual,
  threadPullRequestsOf,
} from "../sourceControl/threadPullRequests.ts";

const LEAD_AWAY =
  "The parent of this subagent is archived or settled, so nobody would hear of later changes. Open the parent again to watch this pull request.";

/**
 * Why a thread may not watch: its own subagent does, a lead of it is away, or it works for a thread
 * on another machine, which hears only the result of the task and nothing after it.
 */
export class PullRequestWatchRefusedError extends Schema.TaggedError<PullRequestWatchRefusedError>()(
  "PullRequestWatchRefusedError",
  { watcherId: Schema.NullOr(ThreadId), leadAway: Schema.optional(Schema.Literal(true)) },
) {
  override get message(): string {
    if (this.leadAway) return LEAD_AWAY;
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
 * Nobody hears a subagent while a lead above it is archived or settled, so its watches wake nobody
 * and end. The state alone decides: automatic settling sets `settledAt` back in time.
 */
const isUnheard = Effect.fnUntraced(function* (
  projections: Pick<Projections, "findThread">,
  thread: Pick<Watcher, "lineage">,
) {
  return (yield* leadsOf(projections, thread)).some(
    (lead) =>
      lead.archivedAt !== null || lead.settledAt !== null || lead.settledOverride === "settled",
  );
});

/** Read under the locks of the leads, so that a wake never starts work after a lead left. */
export const wakesNobody = (
  projections: Pick<Projections, "findThread">,
  thread: Watcher,
  { wake }: Command<"thread.pull-request-watch.sync">,
) => (wake === undefined ? Effect.succeed(false) : isUnheard(projections, thread));

/** What a queued wake may tell when it starts. One for a pull request without its watch is dropped. */
export const heardWatches = Effect.fnUntraced(function* (
  projections: Pick<Projections, "findThread">,
  thread: OrchestrationV2AppThread,
) {
  const unheard = yield* isUnheard(projections, thread);
  return <Projection extends { readonly thread: OrchestrationV2AppThread }>(
    projection: Projection,
  ): Projection =>
    unheard ? { ...projection, thread: { ...projection.thread, pullRequests: [] } } : projection;
});

/**
 * The projections of the watch reactor. A watch to end looks like one of a settled thread, which each
 * pass ends without a wake: one that nobody hears, and one that another thread of the family took
 * over since. Of two on a pull request, the one that started later stays.
 */
export const watchProjections = Effect.map(ProjectionStore.ProjectionStoreV2, (projections) => ({
  getThreadsWithPullRequests: Effect.fnUntraced(function* (
    ...args: Parameters<Projections["getThreadsWithPullRequests"]>
  ) {
    const once = readOnce(projections);
    const newest = new Map<string, { readonly threadId: ThreadId; readonly startedAt: string }>();
    const threads = yield* Effect.forEach(
      yield* projections.getThreadsWithPullRequests(...args),
      (thread) =>
        Effect.gen(function* () {
          const outermost = (yield* leadsOf(once, thread)).at(-1)?.id ?? thread.id;
          const keyOf = (link: ThreadPullRequestLink) =>
            `${outermost} ${threadPullRequestKeyOf(namesOf(link).at(-1)!)}`;
          const unheard = yield* isUnheard(once, thread);
          for (const link of unheard ? [] : threadPullRequestsOf(thread)) {
            if (link.watch === undefined || link.source === "stack-dismissed") continue;
            const { startedAt } = link.watch;
            const other = newest.get(keyOf(link));
            if (other === undefined || Date.parse(startedAt) > Date.parse(other.startedAt))
              newest.set(keyOf(link), { threadId: thread.id, startedAt });
          }
          return { thread, keyOf };
        }),
    );
    return threads.flatMap(({ thread, keyOf }) => {
      const links = threadPullRequestsOf(thread);
      const ending = links.filter(
        (link) => link.watch !== undefined && newest.get(keyOf(link))?.threadId !== thread.id,
      );
      if (ending.length === 0) return [thread];
      return [
        { ...thread, settledOverride: "settled" as const, pullRequests: ending },
        { ...thread, pullRequests: links.filter((link) => !ending.includes(link)) },
      ];
    });
  }),
}));

type SettlementReads = Pick<
  Projections,
  "findThread" | "getThreadsWithPullRequests" | "listAppOwnedChildThreadIds"
>;

/** The leads of all watches, found upwards from them. A single thread without subagents has none. */
const watchedLeads = Effect.fnUntraced(function* (
  projections: SettlementReads,
  [first, ...rest]: ReadonlyArray<{ readonly id: ThreadId }>,
) {
  const held = new Set<ThreadId>();
  if (first === undefined) return held;
  if (rest.length === 0 && (yield* projections.listAppOwnedChildThreadIds(first.id)).length === 0)
    return held;
  const once = readOnce(projections);
  const threads = yield* projections.getThreadsWithPullRequests(undefined, {
    watchCandidatesOnly: true,
  });
  for (const thread of threads) {
    if (!thread.pullRequests?.some((link) => link.watch !== undefined)) continue;
    for (const { id } of yield* leadsOf(once, thread)) held.add(id);
  }
  return held;
});

/** Settling a lead ends the watches below it, so it settles by itself only after they ended. */
export const withoutWatchedLeads =
  (projections: SettlementReads) =>
  <Thread extends { readonly id: ThreadId }>(threads: ReadonlyArray<Thread>) =>
    Effect.map(watchedLeads(projections, threads), (held) =>
      threads.filter(({ id }) => !held.has(id)),
    );

/** Checked again under the lock of the lead, which a new watch below it takes too. */
export const refuseWatched = Effect.fnUntraced(function* (
  projections: SettlementReads,
  { threadId }: { readonly threadId: ThreadId },
) {
  if ((yield* watchedLeads(projections, [{ id: threadId }])).has(threadId))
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

/**
 * The thread that watches the pull request already, among all that work for the same outermost lead.
 * A watch that nobody hears is about to end, so another thread may take over at once.
 */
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
    if ((leads.at(-1)?.id ?? watcher.id) !== outermost || (yield* isUnheard(once, watcher)))
      continue;
    return {
      threadId: watcher.id,
      isSubagentOfCaller: leads.some((lead) => lead.id === thread.id),
    };
  }
  return null;
});

/** Refuses a watch that nobody would hear, else finds the thread that watches already. */
export const makeFindWatcher = Effect.map(
  ProjectionStore.ProjectionStoreV2,
  (projections) =>
    <E>(
      Failure: new (props: { readonly cause: unknown }) => E,
      thread: Watcher,
      target: ThreadPullRequestKey,
      linked: ThreadPullRequestLink | undefined,
    ) =>
      Effect.gen(function* () {
        const failed = Effect.mapError((cause: unknown) => new Failure({ cause }));
        if (yield* isUnheard(projections, thread).pipe(failed))
          return yield* new PullRequestWatchRefusedError({ watcherId: null, leadAway: true });
        return yield* familyWatcherOf(projections, thread, target, linked).pipe(failed);
      }),
);

/** One thread watches a pull request, so that a lead and its subagent never work on it together. */
export const refuseSecond = Effect.fnUntraced(function* (
  projections: Pick<Projections, "findThread" | "getThreadsWithPullRequests">,
  command: { readonly type: string; readonly watching?: unknown },
  thread: Watcher & { readonly pullRequests?: ReadonlyArray<ThreadPullRequestLink> | undefined },
) {
  if (command.type !== "thread.pull-request.watch" || command.watching !== true) return;
  const target = command as Command<"thread.pull-request.watch">;
  if (yield* isUnheard(projections, thread)) return yield* Effect.fail(LEAD_AWAY);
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
