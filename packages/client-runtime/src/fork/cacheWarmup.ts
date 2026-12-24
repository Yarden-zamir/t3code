import { isTerminalThread } from "@t3tools/contracts/forkTerminalThreads";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import type { makeThreadSyncActivity } from "./threadSyncActivity.ts";

/**
 * Hard cap on the candidate window per environment (unread and waiting threads first, then newest
 * active threads). Capping before skipping cached threads prevents repeated reconnects from
 * crawling down an old unread backlog.
 */
export const CACHE_WARMUP_MAX_THREADS = 5;
// Wait after a shell goes live or a user thread finishes syncing so navigation and sibling
// reconnects never compete with background cache warm-up.
const CACHE_WARMUP_SETTLE_DELAY_MS = 1_500;
// Bound re-selections after user navigation interrupts a warm-up pass.
const CACHE_WARMUP_MAX_USER_YIELDS = 3;

export type CacheWarmupOutcome = "success" | "failure" | "interrupted";

// The thread cache does not save a thread with an active run (`shouldPersistThread`).
const UNSAVED_RUN_STATUSES: ReadonlySet<string> = new Set(["preparing", "starting", "running"]);

/** Unread, or waiting for an answer of the user. The user opens these threads next. */
function needsAttention(thread: OrchestrationV2ThreadShell): boolean {
  if (thread.activityRunStatus === "waiting" || thread.pendingRuntimeRequest !== null) return true;
  // The thread list marks a thread unread with the same rule.
  const completedAt = thread.latestRunCompletedAt ?? null;
  const visitedAt = thread.lastVisitedAt ?? null;
  return (
    completedAt !== null &&
    visitedAt !== null &&
    DateTime.toEpochMillis(completedAt) > DateTime.toEpochMillis(visitedAt)
  );
}

/**
 * The threads to load into the message cache, unread and waiting threads first. Only the top
 * `CACHE_WARMUP_MAX_THREADS` candidates are considered, and a thread whose cache was saved or
 * confirmed in this session at or after its last server change is skipped.
 */
export function selectCacheWarmupThreads(
  threads: ReadonlyArray<OrchestrationV2ThreadShell>,
  cacheSavedAtMs: ReadonlyMap<string, number>,
  confirmedChangedAtMs?: ReadonlyMap<string, number>,
): ReadonlyArray<ThreadId> {
  const byActivity = threads
    .filter(
      (thread) =>
        thread.archivedAt === null &&
        thread.deletedAt === null &&
        thread.settledOverride !== "settled" &&
        !isTerminalThread(thread) &&
        !UNSAVED_RUN_STATUSES.has(thread.activityRunStatus ?? ""),
    )
    .map((thread) => ({ thread, changedAtMs: DateTime.toEpochMillis(thread.updatedAt) }))
    .sort((left, right) => right.changedAtMs - left.changedAtMs);
  const urgent = byActivity.filter(({ thread }) => needsAttention(thread));
  const candidates: Array<{ readonly id: ThreadId; readonly changedAtMs: number }> = [];
  const seen = new Set<ThreadId>();
  for (const { thread, changedAtMs } of [...urgent, ...byActivity]) {
    if (candidates.length >= CACHE_WARMUP_MAX_THREADS) break;
    if (seen.has(thread.id)) continue;
    seen.add(thread.id);
    candidates.push({ id: thread.id, changedAtMs });
  }
  const selected: Array<ThreadId> = [];
  for (const { id, changedAtMs } of candidates) {
    const freshUntilMs = Math.max(
      cacheSavedAtMs.get(id) ?? -Infinity,
      confirmedChangedAtMs?.get(id) ?? -Infinity,
    );
    if (freshUntilMs >= changedAtMs) continue;
    selected.push(id);
  }
  return selected;
}

function sleepAbortable(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return Effect.runPromise(Effect.sleep(ms), { signal }).catch(() => undefined);
}

export interface CacheWarmupSchedulerDeps {
  readonly isForeground: () => boolean;
  readonly isShellLive: (environmentId: EnvironmentId) => boolean;
  readonly isWarmupEnabled: (environmentId: EnvironmentId) => boolean;
  readonly listThreads: (environmentId: EnvironmentId) => ReadonlyArray<OrchestrationV2ThreadShell>;
  readonly listCacheSavedAt: (environmentId: EnvironmentId) => Promise<ReadonlyMap<string, number>>;
  /** Returns `"live"` / `"deleted"` / `"other"` if the UI already mounts this thread, else `null`. */
  readonly mountedThreadStatus: (
    environmentId: EnvironmentId,
    threadId: ThreadId,
  ) => "live" | "deleted" | "other" | null;
  readonly warmThread: (
    environmentId: EnvironmentId,
    threadId: ThreadId,
    signal: AbortSignal,
  ) => Promise<CacheWarmupOutcome>;
  readonly activity: ReturnType<typeof makeThreadSyncActivity>;
  readonly onWarmupStarted?: (environmentId: EnvironmentId) => void;
  readonly onWarmupDone?: (environmentId: EnvironmentId) => void;
  readonly sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
}

/**
 * Queues environments for sequential cache warm-up, waits for quiet after live/user syncs,
 * skips already-mounted threads, yields immediately on user navigation or disconnect, and
 * remembers confirmed thread revisions in memory for the session.
 */
export function createCacheWarmupScheduler(deps: CacheWarmupSchedulerDeps) {
  const sleep = deps.sleep ?? sleepAbortable;
  let run: AbortController | undefined;
  let activeWarm: {
    readonly environmentId: EnvironmentId;
    readonly controller: AbortController;
  } | null = null;
  const queue: Array<EnvironmentId> = [];
  const confirmedChangedAt = new Map<EnvironmentId, Map<ThreadId, number>>();

  const recordConfirmed = (
    environmentId: EnvironmentId,
    threadId: ThreadId,
    changedAtMs: number,
  ) => {
    let entries = confirmedChangedAt.get(environmentId);
    if (entries === undefined) {
      entries = new Map();
      confirmedChangedAt.set(environmentId, entries);
    }
    const previous = entries.get(threadId) ?? -Infinity;
    if (changedAtMs > previous) entries.set(threadId, changedAtMs);
  };

  const waitForQuiet = async (
    environmentId: EnvironmentId,
    signal: AbortSignal,
  ): Promise<boolean> => {
    while (!signal.aborted) {
      await deps.activity.whenNoUserThreadSynchronizes(signal);
      if (signal.aborted) return false;
      await deps.activity.whenNoThreadSynchronizes(environmentId, signal);
      if (signal.aborted) return false;
      const delayController = new AbortController();
      let userStarted = false;
      const stopWatching = deps.activity.onUserSyncStart(() => {
        userStarted = true;
        delayController.abort();
      });
      const onAbort = () => delayController.abort();
      signal.addEventListener("abort", onAbort, { once: true });
      try {
        if (deps.activity.hasUserSync()) {
          userStarted = true;
        } else {
          await sleep(CACHE_WARMUP_SETTLE_DELAY_MS, delayController.signal);
        }
      } finally {
        stopWatching();
        signal.removeEventListener("abort", onAbort);
      }
      if (signal.aborted) return false;
      if (!userStarted && !deps.activity.hasUserSync()) return true;
    }
    return false;
  };

  const warmEnvironment = async (environmentId: EnvironmentId, runSignal: AbortSignal) => {
    const envController = new AbortController();
    const onRunAbort = () => envController.abort();
    runSignal.addEventListener("abort", onRunAbort, { once: true });
    if (runSignal.aborted) envController.abort();
    activeWarm = { environmentId, controller: envController };
    try {
      const envSignal = envController.signal;
      for (let pass = 0; pass <= CACHE_WARMUP_MAX_USER_YIELDS; pass += 1) {
        if (!deps.isShellLive(environmentId)) return;
        if (!(await waitForQuiet(environmentId, envSignal))) return;
        if (!deps.isShellLive(environmentId)) return;
        if (!deps.isWarmupEnabled(environmentId)) return;
        const threads = deps.listThreads(environmentId);
        const changedAtById = new Map<ThreadId, number>(
          threads.map((thread) => [thread.id, DateTime.toEpochMillis(thread.updatedAt)]),
        );
        const savedAt = await deps
          .listCacheSavedAt(environmentId)
          .catch(() => new Map<string, number>());
        if (envSignal.aborted || !deps.isShellLive(environmentId)) return;
        const threadIds = selectCacheWarmupThreads(
          threads,
          savedAt,
          confirmedChangedAt.get(environmentId),
        );
        deps.onWarmupStarted?.(environmentId);
        let yieldedToUser = false;
        for (const threadId of threadIds) {
          if (envSignal.aborted || !deps.isShellLive(environmentId)) return;
          if (deps.activity.hasUserSync()) {
            yieldedToUser = true;
            break;
          }
          const mountedStatus = deps.mountedThreadStatus(environmentId, threadId);
          if (mountedStatus !== null) {
            if (mountedStatus === "live" || mountedStatus === "deleted") {
              const changedAtMs = changedAtById.get(threadId);
              if (changedAtMs !== undefined) recordConfirmed(environmentId, threadId, changedAtMs);
            }
            continue;
          }
          const attemptController = new AbortController();
          const onEnvAbort = () => attemptController.abort();
          const stopWatchingUser = deps.activity.onUserSyncStart(() => {
            yieldedToUser = true;
            attemptController.abort();
          });
          envSignal.addEventListener("abort", onEnvAbort, { once: true });
          let outcome: CacheWarmupOutcome;
          try {
            if (deps.activity.hasUserSync()) {
              yieldedToUser = true;
              outcome = "interrupted";
            } else {
              outcome = await deps.warmThread(environmentId, threadId, attemptController.signal);
            }
          } finally {
            stopWatchingUser();
            envSignal.removeEventListener("abort", onEnvAbort);
          }
          if (envSignal.aborted) return;
          if (outcome === "success") {
            const changedAtMs = changedAtById.get(threadId);
            if (changedAtMs !== undefined) recordConfirmed(environmentId, threadId, changedAtMs);
          } else if (yieldedToUser) {
            break;
          }
        }
        if (!yieldedToUser) {
          deps.onWarmupDone?.(environmentId);
          return;
        }
      }
    } finally {
      runSignal.removeEventListener("abort", onRunAbort);
      if (activeWarm?.controller === envController) activeWarm = null;
    }
  };

  const drain = async () => {
    if (run !== undefined) return;
    const controller = new AbortController();
    run = controller;
    try {
      for (;;) {
        if (controller.signal.aborted) return;
        const environmentId = queue.shift();
        if (environmentId === undefined) return;
        await warmEnvironment(environmentId, controller.signal);
      }
    } finally {
      run = undefined;
      if (deps.isForeground() && queue.length > 0) void drain();
    }
  };

  const enqueue = (environmentId: EnvironmentId) => {
    if (!deps.isForeground() || queue.includes(environmentId)) return;
    queue.push(environmentId);
    void drain();
  };

  const abortEnvironment = (environmentId: EnvironmentId) => {
    if (activeWarm?.environmentId === environmentId) activeWarm.controller.abort();
  };

  const forgetEnvironment = (environmentId: EnvironmentId) => {
    confirmedChangedAt.delete(environmentId);
    abortEnvironment(environmentId);
  };

  const pauseAll = () => {
    queue.length = 0;
    run?.abort();
  };

  const dispose = () => {
    pauseAll();
    activeWarm?.controller.abort();
    confirmedChangedAt.clear();
  };

  return {
    enqueue,
    abortEnvironment,
    forgetEnvironment,
    pauseAll,
    dispose,
  };
}
