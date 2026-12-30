import { CommandId, EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  THREAD_CUSTOM_SHELL_CODE,
  THREAD_GUARD_UNSUPPORTED_CODE,
  THREAD_NOT_IDLE_CODE,
  THREAD_OUTCOME_UNKNOWN_CODE,
} from "@t3tools/contracts/forkOnlyIfIdle";
import { OrchestrationV2DispatchCommandError } from "@t3tools/contracts/orchestrationV2";
import { EnvironmentRpcUnavailableError } from "@t3tools/client-runtime/rpc";
import { isAtomCommandInterrupted } from "@t3tools/client-runtime/state/runtime";
import * as ThreadUndo from "@t3tools/client-runtime/state/thread-undo";
import * as Cause from "effect/Cause";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { mSource } from "gt-react";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

import { leftToSay, runForThreads } from "../components/sidebar/bulkThreadRun";
import {
  releaseThreadUndoShortcut,
  showThreadUndoNotice,
  threadUndoClaimsShortcut,
  useThreadUndoNotice,
} from "./showThreadUndoNotice";
import { toastManager } from "../components/ui/toast";
import { sayUnknownOutcome } from "../state/forkUnknownOutcome";
import { ThreadUndoBatch } from "./threadUndoBatch";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => {
  vi.runAllTimers();
  vi.useRealTimers();
});

const notice = () => useThreadUndoNotice.getState().notice;
const tick = (ms = 0) => vi.advanceTimersByTimeAsync(ms);

interface Row {
  readonly environmentId: string;
  readonly key: string;
}
const rows = (environmentId: string, ...keys: string[]): Row[] =>
  keys.map((key) => ({ environmentId, key }));

const NO_ANSWER = AsyncResult.failure(
  Cause.fail(
    new OrchestrationV2DispatchCommandError({
      commandId: CommandId.make("command"),
      commandType: "thread.settle",
      message: "no answer",
      code: THREAD_OUTCOME_UNKNOWN_CODE,
    }),
  ),
);
const isRunning = () => notice()?.progress != null;

/** Threads that each answer when the test says so, and the ones that are snoozed by now. */
function machines() {
  const snoozed = new Set<string>();
  const answers = new Map<string, (() => void)[]>();
  /** Changed again on another machine. */
  const newer = new Set<string>();
  /** Like `snoozeThread` of `useThreadActions`. */
  const snooze = async (key: string) => {
    const claim = ThreadUndo.begin("snooze", key);
    await new Promise<void>((resolve) => answers.set(key, [...(answers.get(key) ?? []), resolve]));
    snoozed.add(key);
    showThreadUndoNotice({
      action: "Snoozed",
      claim,
      failureTitle: "Failed",
      undo: async () => {
        snoozed.delete(key);
        return AsyncResult.success(undefined);
      },
    });
    return AsyncResult.success(undefined);
  };
  const answer = async (...keys: string[]) => {
    for (const key of keys) answers.get(key)!.shift()!();
    await tick();
  };
  const snoozeAll = (threads: ReadonlyArray<Row>) => {
    const batch = new ThreadUndoBatch(
      "Snoozed",
      threads.length,
      async (key, undo) => (newer.has(key) ? AsyncResult.failure(Cause.interrupt()) : undo()),
      showThreadUndoNotice,
    );
    return runForThreads(
      threads,
      ({ key }) => batch.send(() => snooze(key)),
      () => batch.isUndone,
    ).finally(() => batch.close());
  };
  const undo = async () => {
    void notice()!.undo();
    await tick();
  };
  return { snoozed, answers, newer, snooze, answer, snoozeAll, undo };
}

it("has one notice from the start, and Undo takes back what is still on its way", async () => {
  const { snoozed, answers, answer, snoozeAll, undo } = machines();
  const run = snoozeAll(rows("mac", "a", "b", "c", "d", "e", "f", "g"));
  expect(isRunning()).toBe(true);
  await answer("b");
  expect([...snoozed]).toEqual(["b"]);

  await undo();
  expect([...snoozed]).toEqual([]);
  // Four at a time, and one place was free before Undo.
  await answer("e", "a", "d");
  expect([...snoozed]).toEqual([]);
  expect(notice()).toBeNull();
  expect([...answers.keys()]).toEqual(["a", "b", "c", "d", "e"]);
  await answer("c");
  expect([await run, [...snoozed]]).toEqual([[], []]);
});

it("can be stopped before the first answer", async () => {
  const { snoozed, answer, snoozeAll, undo } = machines();
  void snoozeAll(rows("mac", "a", "b"));
  await undo();
  expect(notice()).toBeNull();
  await answer("a", "b");
  expect([...snoozed]).toEqual([]);
});

it("keeps a single action of the same kind apart, and both notices are seen", async () => {
  const { snoozed, snooze, answer, snoozeAll, undo } = machines();
  const run = snoozeAll(rows("mac", "a", "b"));
  await answer("a");
  void snooze("alone");
  await answer("alone");
  expect(notice()).toMatchObject({ count: 1, progress: undefined });
  await answer("b");
  await run;
  // The one behind it gets its own five seconds once it shows.
  await tick(4_900);
  expect(notice()).toMatchObject({ count: 1 });
  await tick(100);
  expect(notice()).toMatchObject({ count: 2, progress: null });
  await tick(4_900);
  await undo();
  expect([...snoozed]).toEqual(["alone"]);
});

it("lets a notice go in time while a hidden group makes progress", async () => {
  const { snooze, answer, snoozeAll } = machines();
  const run = snoozeAll(rows("mac", "a", "b"));
  void snooze("alone");
  await answer("alone");
  expect(isRunning()).toBe(false);
  await tick(3_000);
  await answer("a");
  await tick(2_000);
  expect(isRunning()).toBe(true);
  await answer("b");
  await run;
});

it("binds each answer to the action that asked, when a newer one has the same thread", async () => {
  const { snoozed, answer, snoozeAll, undo } = machines();
  void snoozeAll(rows("mac", "a"));
  const second = snoozeAll(rows("mac", "a", "b"));
  // The older answer comes first, and its claim gave way to the newer action.
  await answer("a");
  await answer("b", "a");
  await second;
  expect(notice()).toMatchObject({ count: 2, progress: null });
  await undo();
  expect([...snoozed]).toEqual([]);
});

it("leaves a thread alone that changed again since", async () => {
  const { snoozed, newer, answer, snoozeAll, undo } = machines();
  const run = snoozeAll(rows("mac", "a", "b"));
  await answer("a", "b");
  await run;
  newer.add("a");
  await undo();
  expect([...snoozed]).toEqual(["a"]);
});

it("does not take the shortcut back from a text field with each answer", async () => {
  const { answer, snoozeAll } = machines();
  const run = snoozeAll(rows("mac", "a", "b"));
  expect(threadUndoClaimsShortcut()).toBe(true);
  releaseThreadUndoShortcut();
  await answer("a", "b");
  await run;
  expect(threadUndoClaimsShortcut()).toBe(false);
});

it("still says after Undo that a thread may change, when no answer came", async () => {
  const { undo } = machines();
  const answer = Promise.withResolvers<void>();
  const batch = new ThreadUndoBatch("Archived", 1, (_, take) => take(), showThreadUndoNotice);
  const run = runForThreads(
    rows("silent", "a"),
    () => batch.send(() => answer.promise.then(() => NO_ANSWER)),
    () => batch.isUndone,
  );
  await undo();
  answer.resolve();
  const left = await run;
  batch.close();
  expect(leftToSay(left, batch.isUndone)).toMatchObject([{ thread: { key: "a" }, why: "unknown" }]);
  expect(leftToSay([{ thread: "b", why: "busy" }], batch.isUndone)).toEqual([]);
});

it("does not ask a machine again that gave no answer, and reaches the others", async () => {
  const asked: string[] = [];
  const left = await runForThreads(
    [...rows("silent", "s1", "s2", "s3", "s4", "s5"), ...rows("mac", "m1")],
    async ({ environmentId, key }) => {
      asked.push(key);
      return environmentId === "silent" ? NO_ANSWER : AsyncResult.success(undefined);
    },
  );
  expect(asked).toEqual(["s1", "s2", "s3", "s4", "m1"]);
  expect(new Map(left.map(({ thread, why }) => [thread.key, why]))).toEqual(
    new Map([
      ["s1", "unknown"],
      ["s2", "unknown"],
      ["s3", "unknown"],
      ["s4", "unknown"],
      ["s5", "unreachable"],
    ]),
  );
});

it("says why a thread stayed", async () => {
  const failure = (error: unknown) => AsyncResult.failure(Cause.fail(error));
  const refused = (code?: string) =>
    failure(
      new OrchestrationV2DispatchCommandError({
        commandId: CommandId.make("command"),
        commandType: "thread.archive",
        message: "refused",
        ...(code !== undefined && { code }),
      }),
    );
  const gone = { environmentId: "mac", message: "gone" };
  const results = {
    ok: AsyncResult.success(undefined),
    busy: refused(THREAD_NOT_IDLE_CODE),
    customShell: refused(THREAD_CUSTOM_SHELL_CODE),
    outdated: refused(THREAD_GUARD_UNSUPPORTED_CODE),
    unreachable: failure(new EnvironmentRpcUnavailableError(gone)),
    unknown: failure(new EnvironmentRpcUnavailableError({ ...gone, outcomeUnknown: true })),
    changed: "changed" as const,
    broken: refused(),
  };
  const left = await runForThreads(rows("mac", ...Object.keys(results)), ({ key }) => {
    const result = results[key as keyof typeof results];
    return typeof result === "string" ? result : Promise.resolve(result);
  });
  const reasons = new Map(left.map(({ thread, why }) => [thread.key, why]));
  expect(reasons.has("ok")).toBe(false);
  for (const why of ["busy", "customShell", "outdated", "unreachable", "unknown", "changed"])
    expect(reasons.get(why)).toBe(why);
  expect(reasons.get("broken")).toMatchObject({ error: { message: "refused" } });
});

it("says for a single change without an answer that it may have happened, not that it failed", async () => {
  const add = vi.spyOn(toastManager, "add").mockReturnValue("toast");
  const target = {
    environmentId: EnvironmentId.make("mac"),
    input: { threadId: ThreadId.make("thread") },
  };
  const say = () =>
    sayUnknownOutcome(Promise.resolve(NO_ANSWER), target, () => "My thread", mSource);
  // Every caller passes over an interrupt, and none says "Failed to pin thread".
  expect(isAtomCommandInterrupted(await say())).toBe(true);
  expect(add).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      title: "No answer for “My thread”",
      description: "The machine did not answer. The change may still have happened.",
    }),
  );
  // A group has a notice of its own.
  expect(await ThreadUndo.ownedBy({}, say)).toBe(NO_ANSWER);
  expect(add).toHaveBeenCalledOnce();
  add.mockRestore();
});
