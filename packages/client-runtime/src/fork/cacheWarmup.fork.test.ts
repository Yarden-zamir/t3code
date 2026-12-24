import { EnvironmentId, RuntimeRequestId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { TERMINAL_THREAD_INSTANCE_ID } from "@t3tools/contracts/forkTerminalThreads";
import { describe, expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as SubscriptionRef from "effect/SubscriptionRef";

import { v2ThreadShell } from "../state/orchestrationV2TestFixtures.ts";
import type { EnvironmentThreadStatus } from "../state/threadState.ts";
import {
  CACHE_WARMUP_MAX_THREADS,
  type CacheWarmupOutcome,
  createCacheWarmupScheduler,
  selectCacheWarmupThreads,
} from "./cacheWarmup.ts";
import { makeThreadSyncActivity } from "./threadSyncActivity.ts";

const at = (ms: number) => DateTime.makeUnsafe(ms);

/** Thread `n` changed at `n` seconds, so a higher number is newer. */
const thread = (n: number, fields: Partial<typeof v2ThreadShell> = {}) => ({
  ...v2ThreadShell,
  id: ThreadId.make(`thread-${n}`),
  updatedAt: at(n * 1_000),
  archivedAt: null,
  deletedAt: null,
  activeRunId: null,
  pendingRuntimeRequest: null,
  ...fields,
});

const ids = (...numbers: ReadonlyArray<number>) => numbers.map((n) => `thread-${n}`);

describe("selectCacheWarmupThreads", () => {
  it("takes unread and waiting threads first, then the newest, and excludes settled or active runs", () => {
    const threads = [
      thread(1),
      thread(2, { latestRunCompletedAt: at(2_000), lastVisitedAt: at(1_000) }),
      thread(3, { activityRunStatus: "waiting" }),
      thread(4, {
        pendingRuntimeRequest: {
          id: RuntimeRequestId.make("approval"),
          kind: "user_input",
          createdAt: at(4_000),
        },
      }),
      thread(40, { activityRunStatus: "running" }),
      thread(41, { activityRunStatus: "starting" }),
      ...Array.from({ length: CACHE_WARMUP_MAX_THREADS }, (_, index) => thread(10 + index)),
      thread(30, { archivedAt: at(30_000) }),
      thread(31, { deletedAt: at(31_000) }),
      thread(32, { providerInstanceId: TERMINAL_THREAD_INSTANCE_ID }),
      thread(33, {
        settledOverride: "settled",
        latestRunCompletedAt: at(33_000),
        lastVisitedAt: at(1_000),
      }),
    ];

    expect(selectCacheWarmupThreads(threads, new Map())).toEqual(ids(4, 3, 2, 14, 13));
  });

  it("skips a thread whose cache was saved or session-confirmed at or after its last change", () => {
    const threads = [thread(1), thread(2), thread(3), thread(4)];
    const savedAt = new Map([
      ["thread-4", 4_000],
      ["thread-2", 1_999],
    ]);
    const confirmedAt = new Map([
      ["thread-3", 3_000],
      ["thread-2", 1_500],
    ]);

    expect(selectCacheWarmupThreads(threads, savedAt, confirmedAt)).toEqual(ids(2, 1));
  });

  it("caps the candidate window before skipping cached threads so reconnects do not crawl an unread backlog", () => {
    const total = CACHE_WARMUP_MAX_THREADS + 5;
    const threads = Array.from({ length: total }, (_, index) =>
      thread(index + 1, { latestRunCompletedAt: at(100_000), lastVisitedAt: at(0) }),
    );

    const first = selectCacheWarmupThreads(threads, new Map());
    expect(first).toHaveLength(CACHE_WARMUP_MAX_THREADS);
    expect(first[0]).toBe(`thread-${total}`);

    const savedAfterFirst = new Map(first.map((id) => [id, total * 1_000] as const));
    expect(selectCacheWarmupThreads(threads, savedAfterFirst)).toEqual([]);
  });
});

describe("createCacheWarmupScheduler", () => {
  const env = EnvironmentId.make("env-1");

  it("skips mounted live threads and remembers session-confirmed revisions across reconnects", async () => {
    const activity = makeThreadSyncActivity();
    let mounted = new Map<ThreadId, "live" | "deleted" | "other">([
      [ThreadId.make("thread-2"), "live"],
    ]);
    const started: Array<ThreadId> = [];
    const pending = new Map<ThreadId, (outcome: CacheWarmupOutcome) => void>();
    let warmStartedResolve: (() => void) | undefined;
    const warmStarted = new Promise<void>((resolve) => {
      warmStartedResolve = resolve;
    });
    const doneWaiters: Array<() => void> = [];
    const nextDone = () =>
      new Promise<void>((resolve) => {
        doneWaiters.push(resolve);
      });
    const scheduler = createCacheWarmupScheduler({
      isForeground: () => true,
      isShellLive: () => true,
      isWarmupEnabled: () => true,
      listThreads: () => [thread(2), thread(1)],
      listCacheSavedAt: async () => new Map(),
      mountedThreadStatus: (_env, id) => mounted.get(id) ?? null,
      warmThread: (_env, id, signal) =>
        new Promise<CacheWarmupOutcome>((resolve) => {
          started.push(id);
          warmStartedResolve?.();
          const finish = (outcome: CacheWarmupOutcome) => {
            pending.delete(id);
            resolve(outcome);
          };
          signal.addEventListener("abort", () => finish("interrupted"), { once: true });
          pending.set(id, finish);
        }),
      onWarmupDone: () => {
        doneWaiters.shift()?.();
      },
      activity,
      sleep: async () => undefined,
    });

    try {
      const firstDone = nextDone();
      scheduler.enqueue(env);
      await warmStarted;
      // thread-2 was already mounted live, so warm-up jumped directly to thread-1.
      expect(started).toEqual(ids(1));

      pending.get(ThreadId.make("thread-1"))?.("success");
      await firstDone;

      // Reconnect after thread-2 unmounts while SQLite still reports no savedAt rows.
      mounted = new Map();
      const secondDone = nextDone();
      scheduler.enqueue(env);
      await secondDone;
      expect(started).toEqual(ids(1));
    } finally {
      scheduler.dispose();
    }
  });

  it.effect(
    "aborts on user sync, re-selects fresh candidates after quiet, and aborts on disconnect",
    () =>
      Effect.gen(function* () {
        const activity = makeThreadSyncActivity();
        const opened = yield* SubscriptionRef.make<{ readonly status: EnvironmentThreadStatus }>({
          status: "cached",
        });
        const setOpenedStatus = (status: EnvironmentThreadStatus) =>
          SubscriptionRef.set(opened, { status });
        yield* activity.follow(env, opened, () => true);

        let shellLive = true;
        let currentThreads = [thread(2), thread(1)];
        const started: Array<ThreadId> = [];
        const aborted: Array<ThreadId> = [];
        const sleepStartedWaiters: Array<() => void> = [];
        const sleepResumes: Array<() => void> = [];
        const threadStartedWaiters: Array<() => void> = [];
        const threadAbortedWaiters: Array<() => void> = [];
        const awaitNext = (waiters: Array<() => void>) => {
          const promise = new Promise<void>((resolve) => {
            waiters.push(resolve);
          });
          return Effect.promise(() => promise);
        };
        const scheduler = createCacheWarmupScheduler({
          isForeground: () => true,
          isShellLive: () => shellLive,
          isWarmupEnabled: () => true,
          listThreads: () => currentThreads,
          listCacheSavedAt: async () => new Map(),
          mountedThreadStatus: () => null,
          warmThread: (_env, id, signal) =>
            new Promise<CacheWarmupOutcome>((resolve) => {
              started.push(id);
              threadStartedWaiters.shift()?.();
              signal.addEventListener(
                "abort",
                () => {
                  aborted.push(id);
                  threadAbortedWaiters.shift()?.();
                  resolve("interrupted");
                },
                { once: true },
              );
            }),
          activity,
          sleep: (_ms, signal) =>
            new Promise<void>((resolve) => {
              const done = () => {
                signal.removeEventListener("abort", done);
                resolve();
              };
              signal.addEventListener("abort", done, { once: true });
              sleepResumes.push(done);
              sleepStartedWaiters.shift()?.();
            }),
        });
        yield* Effect.addFinalizer(() => Effect.sync(() => scheduler.dispose()));

        const firstSleep = awaitNext(sleepStartedWaiters);
        scheduler.enqueue(env);
        yield* firstSleep;
        expect(started).toEqual([]);
        // Only one settle wait before the first thread.
        expect(sleepResumes).toHaveLength(1);
        const firstThread = awaitNext(threadStartedWaiters);
        sleepResumes.shift()!();
        yield* firstThread;
        expect(started).toEqual(ids(2));

        // User opens a chat: in-flight warm-up aborts immediately.
        const firstAborted = awaitNext(threadAbortedWaiters);
        yield* setOpenedStatus("synchronizing");
        yield* firstAborted;
        expect(aborted).toEqual(ids(2));

        // Meanwhile thread-2 is archived; fresh re-selection after user sync finishes warms thread-1.
        currentThreads = [thread(2, { archivedAt: at(3_000) }), thread(1)];
        const secondSleep = awaitNext(sleepStartedWaiters);
        yield* setOpenedStatus("live");
        yield* secondSleep;
        expect(sleepResumes).toHaveLength(1);
        const secondThread = awaitNext(threadStartedWaiters);
        sleepResumes.shift()!();
        yield* secondThread;
        expect(started).toEqual(ids(2, 1));

        // Shell leaving live aborts thread-1 immediately.
        const secondAborted = awaitNext(threadAbortedWaiters);
        shellLive = false;
        scheduler.abortEnvironment(env);
        yield* secondAborted;
        expect(aborted).toEqual(ids(2, 1));
      }).pipe(Effect.scoped),
  );
});
