/**
 * Each sweep asks a batching tracker which watched issues changed, one request per project and
 * host, and reads only those; others are read at most every `SINGLE_READ_MS`. Each thread gets
 * one wake per sweep.
 */
import { CommandId, MessageId } from "@t3tools/contracts/baseSchemas";
import {
  threadIssueKeyOf,
  type IssueDetail,
  type IssueError,
  type ThreadIssueLink,
  type ThreadIssueWatch,
} from "@t3tools/contracts/issue";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import * as IssueService from "../issue/IssueService.ts";
import { forkParked } from "../serverActivation.ts";
import {
  evaluateIssueWatch,
  ISSUE_WATCH_MESSAGE_PREFIX,
  issueWatchMessage,
  issueWatchPaused,
  type IssueWatchSection,
} from "./issueWatch.ts";
import * as Orchestrator from "./Orchestrator.ts";

const SWEEP_MINUTES = 2;
/** Without a batched check, a watched issue is read at most this often, to spare the host quota. */
const SINGLE_READ_MS = 10 * 60_000;
export const ISSUE_WATCH_READ_FAILURE_LIMIT = 8;
/** Issue reads in flight at once, inside a host's own request limit. */
const READS = 4;
/** Clock skew between this server and the tracker, added to each batched window. */
const SKEW_MINUTES = 1;

interface WatchTarget {
  readonly thread: OrchestrationV2ThreadShell;
  readonly link: ThreadIssueLink;
  readonly watch: ThreadIssueWatch;
}

interface Update {
  readonly target: WatchTarget;
  readonly next: ThreadIssueWatch | null;
  readonly section?: IssueWatchSection;
}

const watchKey = ({ thread, link, watch }: WatchTarget) =>
  `${thread.id} ${threadIssueKeyOf(link)} ${watch.startedAt}`;
/** Threads that read an issue through the same project share one read of it. */
const readKey = (link: ThreadIssueLink) => `${link.projectId} ${threadIssueKeyOf(link)}`;
/** One batched check covers a project's issues on one tracker host. */
const groupKey = (link: ThreadIssueLink) =>
  `${link.projectId} ${link.tracker} ${link.host.toLowerCase()}`;

const isWakeHeld = Schema.is(Orchestrator.OrchestratorIssueWakeHeldError);
const isRateLimited = (error: IssueError) =>
  error._tag === "IssueOperationError" && error.reason === "rate-limited";
const rateLimited = (cause: Cause.Cause<IssueError>) =>
  Option.match(Cause.findErrorOption(cause), { onNone: () => false, onSome: isRateLimited });

const logFailure =
  (message: string, fields: Record<string, unknown>) =>
  <E>(cause: Cause.Cause<E>): Effect.Effect<void> =>
    Cause.hasInterruptsOnly(cause)
      ? Effect.interrupt
      : Effect.logWarning(message, { ...fields, cause });

export class IssueWatchReactor extends Context.Service<
  IssueWatchReactor,
  {
    readonly start: () => Effect.Effect<void, never, Scope.Scope>;
    readonly sweep: Effect.Effect<void>;
  }
>()("t3/orchestration-v2/IssueWatchReactor") {}

/** The tracker reads a sweep makes, so tests can provide them without the whole IssueService. */
export class IssueWatchSource extends Context.Service<
  IssueWatchSource,
  Pick<IssueService.IssueService["Service"], "detail" | "changedWithin">
>()("t3/orchestration-v2/IssueWatchReactor/IssueWatchSource") {}

/** @public */
export const makeWithSource = Effect.fn("IssueWatchReactor.makeWithSource")(function* (
  issues: IssueWatchSource["Service"],
) {
  const engine = yield* Orchestrator.OrchestratorV2;
  const random = yield* SecureRandom.SecureRandom;

  /** Watches the last sweep read; a watch new to this process gets a read of its own. */
  let known = new Set<string>();
  const failures = new Map<string, number>();
  const lastReadAt = new Map<string, number>();
  const lastBatchAt = new Map<string, number>();
  /** Issues whose news did not land, as when a wake waits behind a queued one. */
  const unsent = new Set<string>();
  const passes = Semaphore.makeUnsafe(1);

  const entryOf = ({ target, next }: Update) => ({
    tracker: target.link.tracker,
    host: target.link.host,
    scope: target.link.scope,
    key: target.link.key,
    startedAt: target.watch.startedAt,
    watch: next,
  });

  const send = Effect.fn("IssueWatchReactor.send")(function* (
    updates: readonly [Update, ...ReadonlyArray<Update>],
  ) {
    const uuid = yield* random.uuidV4();
    const threadId = updates[0].target.thread.id;
    const sections = updates.flatMap((update) =>
      update.section === undefined ? [] : [update.section],
    );
    const [first, ...rest] = sections;
    yield* engine.dispatch({
      type: "thread.issue-watch.sync",
      commandId: CommandId.make(`server:issue-watch:${threadId}:${uuid}`),
      threadId,
      watches: [entryOf(updates[0]), ...updates.slice(1).map(entryOf)],
      ...(first === undefined
        ? {}
        : {
            wake: {
              ...issueWatchMessage([first, ...rest]),
              messageId: MessageId.make(`${ISSUE_WATCH_MESSAGE_PREFIX}${uuid}`),
            },
          }),
    });
  });

  /** Which watched issues of one group to read this sweep. */
  const plan = Effect.fn("IssueWatchReactor.plan")(function* (
    targets: ReadonlyArray<WatchTarget>,
    now: number,
  ) {
    const first = targets[0]!.link;
    const byKey = new Map(targets.map((target) => [target.link.key, target.link]));
    const keys = [...byKey.keys()];
    const since = lastBatchAt.get(groupKey(first));
    const batched =
      since === undefined
        ? ("all" as const)
        : yield* issues
            .changedWithin({
              projectId: first.projectId,
              tracker: first.tracker,
              host: first.host,
              scope: first.scope,
              keys,
              minutes: (now - since) / 60_000 + SKEW_MINUTES,
            })
            .pipe(
              // A failed check cannot rule an issue out, so each is read and counts its own failure.
              Effect.catch((error) =>
                isRateLimited(error)
                  ? Effect.succeed("paused" as const)
                  : Effect.succeed("all" as const),
              ),
            );
    if (batched === "paused") return [];
    if (batched !== null) lastBatchAt.set(groupKey(first), now);
    const due = (link: ThreadIssueLink) =>
      batched === "all" ||
      (batched === null
        ? now - (lastReadAt.get(readKey(link)) ?? 0) >= SINGLE_READ_MS
        : batched.includes(link.key));
    const fresh = new Set(
      targets.flatMap((target) =>
        !known.has(watchKey(target)) ||
        target.watch.seen === null ||
        unsent.has(readKey(target.link))
          ? [target.link.key]
          : [],
      ),
    );
    return keys.filter((key) => fresh.has(key) || due(byKey.get(key)!));
  });

  const evaluate = (
    targets: ReadonlyArray<WatchTarget>,
    read: Exit.Exit<IssueDetail, IssueError>,
    now: number,
  ): ReadonlyArray<Update> => {
    const link = targets[0]!.link;
    if (Exit.isFailure(read)) {
      unsent.add(readKey(link));
      if (rateLimited(read.cause)) return [];
      return targets.flatMap((target) => {
        const count = (failures.get(watchKey(target)) ?? 0) + 1;
        failures.set(watchKey(target), count);
        return count < ISSUE_WATCH_READ_FAILURE_LIMIT
          ? []
          : [
              {
                target,
                next: null,
                section: {
                  kind: "unreadable" as const,
                  issue: { displayKey: link.displayKey, url: link.url, title: link.title },
                  failures: count,
                },
              },
            ];
      });
    }
    const detail = read.value;
    lastReadAt.set(readKey(link), now);
    unsent.delete(readKey(link));
    return targets.flatMap((target): ReadonlyArray<Update> => {
      failures.delete(watchKey(target));
      const report = evaluateIssueWatch(target.watch, detail);
      const next = report.ended ? null : { startedAt: target.watch.startedAt, seen: report.seen };
      if (report.changes.length > 0) {
        const issue = { displayKey: link.displayKey, url: link.url, title: detail.title };
        return [{ target, next, section: { kind: "report", issue, report } }];
      }
      return JSON.stringify(report.seen) === JSON.stringify(target.watch.seen)
        ? []
        : [{ target, next }];
    });
  };

  const pass = Effect.fn("IssueWatchReactor.pass")(function* () {
    const now = yield* Clock.currentTimeMillis;
    const snapshot = yield* engine.getShellSnapshot({ unsettledOnly: true });
    const targets = snapshot.threads.flatMap((thread) =>
      thread.deletedAt !== null || issueWatchPaused(thread)
        ? []
        : (thread.issues ?? []).flatMap((link) =>
            link.watch === undefined ? [] : [{ thread, link, watch: link.watch }],
          ),
    );
    const present = new Set(targets.map(watchKey));
    for (const key of failures.keys()) if (!present.has(key)) failures.delete(key);
    const read = new Set(targets.map((target) => readKey(target.link)));
    for (const cache of [lastReadAt, unsent]) {
      for (const key of cache.keys()) if (!read.has(key)) cache.delete(key);
    }
    const grouped = new Set(targets.map((target) => groupKey(target.link)));
    for (const key of lastBatchAt.keys()) if (!grouped.has(key)) lastBatchAt.delete(key);

    const groups = Map.groupBy(targets, (target) => groupKey(target.link));
    const updates = yield* Effect.forEach(
      groups.values(),
      Effect.fnUntraced(function* (members) {
        const toRead = new Set(yield* plan(members, now));
        const byIssue = Map.groupBy(
          members.filter((target) => toRead.has(target.link.key)),
          (target) => readKey(target.link),
        );
        return yield* Effect.forEach(
          byIssue.values(),
          (readers) => {
            const { link } = readers[0]!;
            return issues
              .detail({
                projectId: link.projectId,
                tracker: link.tracker,
                host: link.host,
                scope: link.scope,
                key: link.key,
                refresh: true,
              })
              .pipe(
                Effect.exit,
                Effect.flatMap((read) =>
                  Exit.isFailure(read) && Cause.hasInterruptsOnly(read.cause)
                    ? Effect.failCause(read.cause)
                    : Effect.succeed(evaluate(readers, read, now)),
                ),
              );
          },
          { concurrency: READS },
        ).pipe(Effect.map((found) => found.flat()));
      }),
      { concurrency: "unbounded" },
    );
    known = present;

    const byThread = Map.groupBy(updates.flat(), (update) => update.target.thread.id);
    yield* Effect.forEach(
      byThread.values(),
      (threadUpdates) =>
        send([threadUpdates[0]!, ...threadUpdates.slice(1)]).pipe(
          Effect.catchCause((cause) => {
            // The watches keep their last state, so a later read tells the same news again.
            for (const { target } of threadUpdates) unsent.add(readKey(target.link));
            const fields = { threadId: threadUpdates[0]!.target.thread.id };
            return Option.match(Cause.findErrorOption(cause), {
              onNone: () => false,
              onSome: isWakeHeld,
            })
              ? Effect.logDebug("issue watch wake held behind a queued wake", fields)
              : logFailure("issue watch update failed", fields)(cause);
          }),
        ),
      { discard: true },
    );
  }, passes.withPermit);

  const sweep = pass().pipe(
    Effect.catchCause(logFailure("issue watch sweep failed", {})),
    Effect.withSpan("IssueWatchReactor.sweep"),
  );

  const start: IssueWatchReactor["Service"]["start"] = Effect.fn("IssueWatchReactor.start")(
    function* () {
      // A new watch's first read is its baseline, so it reads now: a change before the next
      // sweep would otherwise become part of the baseline and never wake the thread.
      yield* forkParked(
        Stream.runForEach(engine.streamDomainEvents, (event) =>
          event.type === "thread.issue-synced" &&
          (event.payload.issues ?? []).some((link) => link.watch?.seen === null)
            ? sweep
            : Effect.void,
        ).pipe(Effect.catchCause(logFailure("issue watch event stream failed", {}))),
      );
      yield* forkParked(
        sweep.pipe(Effect.repeat(Schedule.spaced(`${SWEEP_MINUTES} minutes`)), Effect.asVoid),
      );
    },
  );

  return { start, sweep } satisfies IssueWatchReactor["Service"];
});

/** @public */
export const makeFromSource = Effect.flatMap(IssueWatchSource, makeWithSource);

/** @public */
export const make = Effect.flatMap(IssueService.IssueService, makeWithSource);

export const layer = Layer.effect(IssueWatchReactor, make);
