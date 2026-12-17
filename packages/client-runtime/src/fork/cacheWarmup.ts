import {
  isTerminalThread,
  type OrchestrationV2ThreadShell,
  type ThreadId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";

/** A warm-up considers the newest unread or waiting threads first, then the newest active threads. */
export const CACHE_WARMUP_NEWEST_THREADS = 5;
/**
 * Hard cap on the candidate window per environment. Capping before skipping cached threads prevents
 * repeated reconnects from crawling down an old unread backlog 15 threads at a time.
 */
export const CACHE_WARMUP_MAX_THREADS = 5;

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
  for (const { thread, changedAtMs } of [
    ...urgent,
    ...byActivity.slice(0, CACHE_WARMUP_NEWEST_THREADS),
  ]) {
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
