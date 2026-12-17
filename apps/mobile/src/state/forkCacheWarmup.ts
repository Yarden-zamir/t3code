import { selectCacheWarmupThreads } from "@t3tools/client-runtime/fork/cacheWarmup";
import { syncTimings } from "@t3tools/client-runtime/fork/syncTimings";
import {
  markWarmingThread,
  threadSyncActivity,
} from "@t3tools/client-runtime/fork/threadSyncActivity";
import { READABLE_THREAD_CACHE_SCHEMA_VERSIONS } from "@t3tools/client-runtime/platform";
import { enabledEnvironmentIds } from "@t3tools/client-runtime/state/connections";
import { EMPTY_ENVIRONMENT_THREAD_STATE } from "@t3tools/client-runtime/state/threads";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { AsyncResult } from "effect/reactivity";
import { AppState } from "react-native";

import { environmentCatalog } from "../connection/catalog";
import { runtime } from "../lib/runtime";
import { MobileDatabase } from "../persistence/mobile-database";
import { appAtomRegistry } from "./atom-registry";
import { environmentServerConfigsAtom } from "./server";
import { environmentShell } from "./shell";
import { environmentThreads, steadyNavigationThreadShellsAtom } from "./threads";

// A thread that does not reach "live" in this time leaves the rest of the warm-up waiting.
const CACHE_WARMUP_THREAD_TIMEOUT_MS = 10_000;
// Wait after a shell goes live or a user thread finishes syncing so navigation and sibling
// reconnects never compete with background cache warm-up.
const CACHE_WARMUP_SETTLE_DELAY_MS = 1_500;

type WarmupOutcome = "success" | "failure" | "interrupted";

function sleepAbortable(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise<void>((resolve) => {
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener("abort", done, { once: true });
  });
}

/**
 * Loads the newest threads of each live environment into the message cache through the thread
 * state atom of an opened thread, one at a time, after navigation and reconnects settle. Yields
 * immediately when the user opens a thread, when the shell leaves "live", or in the background.
 * `mobileWarmRecentChats` turns it off.
 */
export function installCacheWarmup(): () => void {
  // iOS reports "inactive" for a notification banner or the app switcher, so only
  // "background" stops the warm-up.
  let foreground = AppState.currentState !== "background";
  // The running drain. Abort ends it at its next wait.
  let run: AbortController | undefined;
  let activeWarm: {
    readonly environmentId: EnvironmentId;
    readonly controller: AbortController;
  } | null = null;
  const queue: Array<EnvironmentId> = [];
  const shellStatus = new Map<EnvironmentId, { status: string; unsubscribe: () => void }>();
  // Tracks the latest `updatedAt` confirmed in this session per thread so uncacheable (>4 MiB)
  // threads, unchanged snapshots, and clock skew never trigger repeated warm-up loops.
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
      await threadSyncActivity.whenNoUserThreadSynchronizes(signal);
      if (signal.aborted) return false;
      await threadSyncActivity.whenNoThreadSynchronizes(environmentId, signal);
      if (signal.aborted) return false;
      const delayController = new AbortController();
      let userStarted = false;
      const stopWatching = threadSyncActivity.onUserSyncStart(() => {
        userStarted = true;
        delayController.abort();
      });
      const onAbort = () => delayController.abort();
      signal.addEventListener("abort", onAbort, { once: true });
      try {
        if (threadSyncActivity.hasUserSync()) {
          userStarted = true;
        } else {
          await sleepAbortable(CACHE_WARMUP_SETTLE_DELAY_MS, delayController.signal);
        }
      } finally {
        stopWatching();
        signal.removeEventListener("abort", onAbort);
      }
      if (signal.aborted) return false;
      if (!userStarted && !threadSyncActivity.hasUserSync()) return true;
    }
    return false;
  };

  const warmThread = (environmentId: EnvironmentId, threadId: ThreadId, signal: AbortSignal) =>
    new Promise<WarmupOutcome>((resolve) => {
      let settled = false;
      let unsubscribe: (() => void) | undefined;
      // A retained snapshot can show "live" at once, so only the confirmed subscription counts.
      const doneWarming = markWarmingThread(environmentId, threadId, () => finish("success"));
      const finish = (outcome: WarmupOutcome) => {
        if (settled) return;
        settled = true;
        doneWarming();
        clearTimeout(timer);
        signal.removeEventListener("abort", interrupt);
        unsubscribe?.();
        resolve(outcome);
      };
      const interrupt = () => finish("interrupted");
      const timer = setTimeout(interrupt, CACHE_WARMUP_THREAD_TIMEOUT_MS);
      signal.addEventListener("abort", interrupt);
      if (signal.aborted) {
        finish("interrupted");
        return;
      }
      unsubscribe = appAtomRegistry.subscribe(
        environmentThreads.stateAtom(environmentId, threadId),
        (result) => {
          const state = AsyncResult.getOrElse(result, () => EMPTY_ENVIRONMENT_THREAD_STATE);
          if (state.status === "deleted") finish("success");
          else if (Option.isSome(state.error)) finish("failure");
        },
        { immediate: true },
      );
      if (settled) unsubscribe();
    });

  const warmEnvironment = async (environmentId: EnvironmentId, runSignal: AbortSignal) => {
    const envController = new AbortController();
    const onRunAbort = () => envController.abort();
    runSignal.addEventListener("abort", onRunAbort, { once: true });
    if (runSignal.aborted) envController.abort();
    activeWarm = { environmentId, controller: envController };
    try {
      const envSignal = envController.signal;
      if (shellStatus.get(environmentId)?.status !== "live") return;
      if (!(await waitForQuiet(environmentId, envSignal))) return;
      if (shellStatus.get(environmentId)?.status !== "live") return;
      const config = appAtomRegistry.get(environmentServerConfigsAtom).get(environmentId);
      if (config?.settings.mobileWarmRecentChats !== true) return;
      // The threads the thread list shows: child, delegated and hidden threads stay out.
      const threads = appAtomRegistry
        .get(steadyNavigationThreadShellsAtom)
        .filter((thread) => thread.environmentId === environmentId)
        .map((thread) => thread.source);
      const changedAtById = new Map<ThreadId, number>(
        threads.map((thread) => [thread.id, DateTime.toEpochMillis(thread.updatedAt)]),
      );
      const savedAt = await runtime
        .runPromise(
          MobileDatabase.pipe(
            Effect.flatMap((database) =>
              database.listCacheSavedAt(
                environmentId,
                "thread",
                READABLE_THREAD_CACHE_SCHEMA_VERSIONS,
              ),
            ),
          ),
        )
        .catch(() => new Map<string, number>());
      if (envSignal.aborted || shellStatus.get(environmentId)?.status !== "live") return;
      const threadIds = selectCacheWarmupThreads(
        threads,
        savedAt,
        confirmedChangedAt.get(environmentId),
      );
      syncTimings.mark(environmentId, "cacheWarmupStarted");
      for (let index = 0; index < threadIds.length; index += 1) {
        const threadId = threadIds[index]!;
        if (!(await waitForQuiet(environmentId, envSignal))) return;
        if (shellStatus.get(environmentId)?.status !== "live") return;
        const attemptController = new AbortController();
        let yieldedToUser = false;
        const onEnvAbort = () => attemptController.abort();
        const stopWatchingUser = threadSyncActivity.onUserSyncStart(() => {
          yieldedToUser = true;
          attemptController.abort();
        });
        envSignal.addEventListener("abort", onEnvAbort, { once: true });
        let outcome: WarmupOutcome;
        const end = syncTimings.startStep(environmentId, "CacheWarmup.thread");
        try {
          if (threadSyncActivity.hasUserSync()) {
            yieldedToUser = true;
            outcome = "interrupted";
          } else {
            outcome = await warmThread(environmentId, threadId, attemptController.signal);
          }
        } finally {
          stopWatchingUser();
          envSignal.removeEventListener("abort", onEnvAbort);
        }
        end(outcome);
        if (envSignal.aborted) return;
        if (outcome === "success") {
          const changedAtMs = changedAtById.get(threadId);
          if (changedAtMs !== undefined) {
            recordConfirmed(environmentId, threadId, changedAtMs);
          }
        } else if (yieldedToUser) {
          // User navigation interrupted this thread; retry it once user sync settles.
          index -= 1;
        }
      }
      syncTimings.mark(environmentId, "cacheWarmupDone");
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
      // An environment that was queued while a cancelled run ended still waits in the queue.
      if (foreground && queue.length > 0) void drain();
    }
  };

  const enqueue = (environmentId: EnvironmentId) => {
    if (!foreground || queue.includes(environmentId)) return;
    queue.push(environmentId);
    void drain();
  };

  const followEnvironments = () => {
    const enabled = new Set(
      enabledEnvironmentIds(appAtomRegistry.get(environmentCatalog.catalogValueAtom)),
    );
    for (const [environmentId, entry] of shellStatus) {
      if (enabled.has(environmentId)) continue;
      entry.unsubscribe();
      shellStatus.delete(environmentId);
      confirmedChangedAt.delete(environmentId);
      if (activeWarm?.environmentId === environmentId) activeWarm.controller.abort();
    }
    for (const environmentId of enabled) {
      if (shellStatus.has(environmentId)) continue;
      const entry = { status: "empty", unsubscribe: () => {} };
      shellStatus.set(environmentId, entry);
      entry.unsubscribe = appAtomRegistry.subscribe(
        environmentShell.statusAtom(environmentId),
        (status) => {
          const becameLive = status === "live" && entry.status !== "live";
          entry.status = status;
          if (becameLive) enqueue(environmentId);
          else if (status !== "live" && activeWarm?.environmentId === environmentId) {
            activeWarm.controller.abort();
          }
        },
        { immediate: true },
      );
    }
  };

  const unsubscribeCatalog = appAtomRegistry.subscribe(
    environmentCatalog.catalogValueAtom,
    followEnvironments,
    { immediate: true },
  );
  const appState = AppState.addEventListener("change", (state) => {
    if (state === "background") {
      foreground = false;
      queue.length = 0;
      run?.abort();
      return;
    }
    if (state !== "active" || foreground) return;
    foreground = true;
    for (const [environmentId, entry] of shellStatus) {
      if (entry.status === "live") enqueue(environmentId);
    }
  });

  return () => {
    foreground = false;
    queue.length = 0;
    run?.abort();
    activeWarm?.controller.abort();
    appState.remove();
    unsubscribeCatalog();
    for (const entry of shellStatus.values()) entry.unsubscribe();
    shellStatus.clear();
    confirmedChangedAt.clear();
  };
}
