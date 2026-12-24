import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as Scope from "effect/Scope";
import * as SubscriptionRef from "effect/SubscriptionRef";

import type { EnvironmentThreadStatus } from "../state/threadState.ts";
import { syncTimings } from "./syncTimings.ts";
import {
  followThreadSync,
  makeThreadSyncActivity,
  markWarmingThread,
} from "./threadSyncActivity.ts";

const ENVIRONMENT = EnvironmentId.make("environment-1");
const OTHER_ENVIRONMENT = EnvironmentId.make("environment-2");

interface TestThreadState {
  readonly status: EnvironmentThreadStatus;
  readonly data: Option.Option<string>;
}

const value = (status: EnvironmentThreadStatus, data?: string): TestThreadState => ({
  status,
  data: Option.fromNullishOr(data),
});

const threadState = (status: EnvironmentThreadStatus, data?: string) =>
  SubscriptionRef.make(value(status, data));

describe("threadSyncActivity", () => {
  it.effect("waits until no followed thread of the environment synchronizes", () => {
    const controller = new AbortController();
    return Effect.gen(function* () {
      const activity = makeThreadSyncActivity();
      const open = yield* threadState("cached");
      const warm = yield* threadState("synchronizing");
      const other = yield* threadState("synchronizing");
      const warmScope = yield* Scope.make();
      yield* activity.follow(ENVIRONMENT, open);
      yield* activity.follow(ENVIRONMENT, warm).pipe(Scope.provide(warmScope));
      yield* activity.follow(OTHER_ENVIRONMENT, other);
      yield* SubscriptionRef.set(open, value("synchronizing"));
      let idle = false;
      void activity
        .whenNoThreadSynchronizes(ENVIRONMENT, controller.signal)
        .then(() => (idle = true));
      const flush = Effect.promise(() => Promise.resolve());

      yield* SubscriptionRef.set(open, value("live"));
      yield* flush;
      expect(idle).toBe(false);

      // A thread of another environment that still synchronizes does not hold it.
      yield* Scope.close(warmScope, Exit.void);
      yield* flush;
      expect(idle).toBe(true);
    }).pipe(Effect.scoped);
  });

  it.effect("ends the wait on abort", () => {
    const controller = new AbortController();
    return Effect.gen(function* () {
      const activity = makeThreadSyncActivity();
      yield* activity.follow(ENVIRONMENT, yield* threadState("synchronizing"));
      const wait = activity.whenNoThreadSynchronizes(ENVIRONMENT, controller.signal);

      controller.abort();
      yield* Effect.promise(() => wait);
    }).pipe(Effect.scoped);
  });

  it.effect("notifies immediately on user thread sync while ignoring warming threads", () => {
    const controller = new AbortController();
    return Effect.gen(function* () {
      const activity = makeThreadSyncActivity();
      const warming = yield* threadState("cached");
      const opened = yield* threadState("cached");
      let starts = 0;
      const stop = activity.onUserSyncStart(() => {
        starts += 1;
      });
      yield* Effect.addFinalizer(() => Effect.sync(stop));
      yield* activity.follow(ENVIRONMENT, warming, () => false);
      yield* activity.follow(OTHER_ENVIRONMENT, opened, () => true);

      yield* SubscriptionRef.set(warming, value("synchronizing"));
      expect(starts).toBe(0);
      expect(activity.hasUserSync()).toBe(false);

      yield* SubscriptionRef.set(opened, value("synchronizing"));
      expect(starts).toBe(1);
      expect(activity.hasUserSync()).toBe(true);

      let userIdle = false;
      void activity.whenNoUserThreadSynchronizes(controller.signal).then(() => (userIdle = true));
      const flush = Effect.promise(() => Promise.resolve());
      yield* flush;
      expect(userIdle).toBe(false);

      yield* SubscriptionRef.set(opened, value("live"));
      yield* flush;
      expect(activity.hasUserSync()).toBe(false);
      expect(userIdle).toBe(true);
    }).pipe(Effect.scoped);
  });

  it.effect("keeps a warm-up mount out of the open thread timings", () =>
    Effect.gen(function* () {
      syncTimings.enable();
      const environmentId = EnvironmentId.make("warmup-timings-environment");
      const opened = yield* threadState("synchronizing");
      const warmed = yield* threadState("synchronizing");
      const reopened = yield* threadState("live", "retained");
      const doneWarming = markWarmingThread(environmentId, ThreadId.make("warmed"), () => {});
      yield* followThreadSync(environmentId, ThreadId.make("warmed"), warmed);
      yield* SubscriptionRef.set(warmed, value("live", "warmed"));
      doneWarming();
      const marks = () =>
        syncTimings.snapshot().coldStart.environments.get(environmentId)?.marks ?? {};
      expect(marks()).toEqual({});

      yield* followThreadSync(environmentId, ThreadId.make("opened"), opened);
      expect(Object.keys(marks())).toEqual(["threadSynchronizing"]);
      yield* SubscriptionRef.set(opened, value("live", "loaded"));
      expect(Object.keys(marks()).sort()).toEqual([
        "threadLive",
        "threadMessages",
        "threadSynchronizing",
      ]);

      // A state that a warm-up left in memory has its messages at once.
      syncTimings.leftForeground();
      syncTimings.startRun("application-active-probe");
      yield* followThreadSync(environmentId, ThreadId.make("reopened"), reopened);
      const wakeup = syncTimings.snapshot().wakeups[0]?.environments.get(environmentId)?.marks;
      expect(Object.keys(wakeup ?? {}).sort()).toEqual(["threadLive", "threadMessages"]);
    }).pipe(Effect.scoped),
  );
});
