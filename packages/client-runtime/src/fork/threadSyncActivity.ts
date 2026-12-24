import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

import type { EnvironmentThreadStatus } from "../state/threadState.ts";
import { type SyncTimingMark, syncTimings } from "./syncTimings.ts";

/**
 * Counts the thread states that synchronize per environment, so that background work for an
 * environment can wait for them.
 */
export function makeThreadSyncActivity() {
  const synchronizing = new Map<EnvironmentId, number>();
  const idleWaiters = new Map<EnvironmentId, Set<() => void>>();
  let userSynchronizing = 0;
  const userIdleWaiters = new Set<() => void>();
  const userSyncStartListeners = new Set<() => void>();
  const change = (environmentId: EnvironmentId, delta: 1 | -1) => {
    const count = (synchronizing.get(environmentId) ?? 0) + delta;
    if (count > 0) {
      synchronizing.set(environmentId, count);
      return;
    }
    synchronizing.delete(environmentId);
    const waiters = idleWaiters.get(environmentId);
    idleWaiters.delete(environmentId);
    for (const resolve of waiters ?? []) resolve();
  };
  const changeUser = (delta: 1 | -1) => {
    userSynchronizing = Math.max(0, userSynchronizing + delta);
    if (delta === 1) {
      for (const listener of Array.from(userSyncStartListeners)) listener();
      return;
    }
    if (userSynchronizing === 0) {
      const waiters = Array.from(userIdleWaiters);
      userIdleWaiters.clear();
      for (const resolve of waiters) resolve();
    }
  };

  const follow = Effect.fn("ThreadSyncActivity.follow")(function* <
    S extends { readonly status: EnvironmentThreadStatus },
  >(
    environmentId: EnvironmentId,
    state: SubscriptionRef.SubscriptionRef<S>,
    isUserThread: () => boolean = () => true,
  ): Effect.fn.Return<void, never, Scope.Scope> {
    let counted = false;
    let countedUser = false;
    const track = (status: EnvironmentThreadStatus) => {
      const active = status === "synchronizing";
      if (active === counted) return;
      counted = active;
      change(environmentId, active ? 1 : -1);
      if (active) {
        if (isUserThread()) {
          countedUser = true;
          changeUser(1);
        }
      } else if (countedUser) {
        countedUser = false;
        changeUser(-1);
      }
    };
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        if (counted) change(environmentId, -1);
        if (countedUser) changeUser(-1);
      }),
    );
    track((yield* SubscriptionRef.get(state)).status);
    yield* SubscriptionRef.changes(state).pipe(
      Stream.runForEach((value) => Effect.sync(() => track(value.status))),
      Effect.forkScoped({ startImmediately: true }),
    );
  });

  /** Resolves once no followed thread state of the environment synchronizes, or on abort. */
  const whenNoThreadSynchronizes = (environmentId: EnvironmentId, signal: AbortSignal) =>
    new Promise<void>((resolve) => {
      if (!synchronizing.has(environmentId) || signal.aborted) return resolve();
      const waiters = idleWaiters.get(environmentId) ?? new Set<() => void>();
      idleWaiters.set(environmentId, waiters);
      const done = () => {
        waiters.delete(done);
        signal.removeEventListener("abort", done);
        resolve();
      };
      waiters.add(done);
      signal.addEventListener("abort", done);
    });

  /** Resolves once no user-opened thread synchronizes in any environment, or on abort. */
  const whenNoUserThreadSynchronizes = (signal: AbortSignal) =>
    new Promise<void>((resolve) => {
      if (userSynchronizing === 0 || signal.aborted) return resolve();
      const done = () => {
        userIdleWaiters.delete(done);
        signal.removeEventListener("abort", done);
        resolve();
      };
      userIdleWaiters.add(done);
      signal.addEventListener("abort", done);
    });

  /** Notifies immediately whenever a user-opened thread starts synchronizing. */
  const onUserSyncStart = (listener: () => void) => {
    userSyncStartListeners.add(listener);
    return () => {
      userSyncStartListeners.delete(listener);
    };
  };

  return {
    follow,
    whenNoThreadSynchronizes,
    hasUserSync: () => userSynchronizing > 0,
    whenNoUserThreadSynchronizes,
    onUserSyncStart,
  };
}

export const threadSyncActivity = makeThreadSyncActivity();

const THREAD_TIMING_MARKS: Partial<Record<EnvironmentThreadStatus, SyncTimingMark>> = {
  synchronizing: "threadSynchronizing",
  live: "threadLive",
};

// Each warming thread maps to the callback for its next confirmed subscription.
const warmingThreads = new Map<string, () => void>();
const threadKey = (environmentId: EnvironmentId, threadId: ThreadId) =>
  `${environmentId}\u0000${threadId}`;

/**
 * Marks a background mount of a thread until the result is called. It stays out of the open
 * thread timings, and `onConfirmed` runs when its subscription confirms the state. A retained
 * "live" status shows before that confirmation. A user who opens that thread meanwhile gets no
 * open thread marks for it.
 */
export const markWarmingThread = (
  environmentId: EnvironmentId,
  threadId: ThreadId,
  onConfirmed: () => void,
) => {
  const key = threadKey(environmentId, threadId);
  warmingThreads.set(key, onConfirmed);
  return () => {
    if (warmingThreads.get(key) === onConfirmed) warmingThreads.delete(key);
  };
};

/** Called after a thread subscription applied its completion marker and kept the result. */
export const confirmThreadSync = (environmentId: EnvironmentId, threadId: ThreadId) => {
  warmingThreads.get(threadKey(environmentId, threadId))?.();
};

/**
 * Follows a thread state for the sync activity, and for the sync timings when they record.
 * "threadMessages" marks the first state with data: from the device cache, a retained warm-up
 * state, or the server.
 */
export const followThreadSync = <
  S extends { readonly status: EnvironmentThreadStatus; readonly data: Option.Option<unknown> },
>(
  environmentId: EnvironmentId,
  threadId: ThreadId,
  state: SubscriptionRef.SubscriptionRef<S>,
): Effect.Effect<void, never, Scope.Scope> => {
  const key = threadKey(environmentId, threadId);
  const counts = () => !warmingThreads.has(key);
  const mark = Effect.sync(() => {
    if (counts()) syncTimings.mark(environmentId, "threadMessages");
  });
  const markMessages = Effect.fnUntraced(function* (): Effect.fn.Return<void, never, Scope.Scope> {
    if (!syncTimings.enabled) return;
    if (Option.isSome((yield* SubscriptionRef.get(state)).data)) return yield* mark;
    yield* SubscriptionRef.changes(state).pipe(
      Stream.filter((value) => Option.isSome(value.data)),
      Stream.runHead,
      Effect.andThen(mark),
      Effect.forkScoped({ startImmediately: true }),
    );
  });
  return threadSyncActivity
    .follow(environmentId, state, counts)
    .pipe(
      Effect.andThen(
        syncTimings.followStatus<S>(environmentId, state, THREAD_TIMING_MARKS, counts),
      ),
      Effect.andThen(markMessages()),
    );
};
