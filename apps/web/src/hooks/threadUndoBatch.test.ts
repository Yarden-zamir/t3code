import { CommandId } from "@t3tools/contracts/baseSchemas";
import { THREAD_NOT_IDLE_CODE } from "@t3tools/contracts/forkOnlyIfIdle";
import { OrchestrationV2DispatchCommandError } from "@t3tools/contracts/orchestrationV2";
import * as ThreadUndo from "@t3tools/client-runtime/state/thread-undo";
import * as Cause from "effect/Cause";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

import { runForThreads } from "../components/sidebar/bulkThreadRun";
import { showThreadUndoNotice, useThreadUndoNotice } from "./showThreadUndoNotice";
import { startThreadUndoBatch } from "./threadUndoBatch";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => {
  vi.runAllTimers();
  vi.useRealTimers();
});

const notice = () => useThreadUndoNotice.getState().notice;

/** Threads that each answer when the test says so, and what is snoozed on the machines. */
function machines() {
  const snoozed = new Set<string>();
  const answers = new Map<string, () => void>();
  /** Like `snoozeThread` of `useThreadActions`. */
  const snooze = async (key: string) => {
    const claim = ThreadUndo.begin("snooze", key);
    await new Promise<void>((resolve) => answers.set(key, resolve));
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
    for (const key of keys) answers.get(key)!();
    await vi.advanceTimersByTimeAsync(0);
  };
  return { snoozed, answers, snooze, answer };
}

function snoozeAll(keys: ReadonlyArray<string>, snooze: (key: string) => Promise<never | object>) {
  const stopped = vi.fn();
  const batch = startThreadUndoBatch("snooze", stopped);
  const result = runForThreads(
    keys,
    (key) => batch.send(key, () => snooze(key)) as ReturnType<Parameters<typeof runForThreads>[1]>,
    batch.isUndone,
  ).finally(batch.finish);
  return { result, stopped };
}

const TEN = Array.from({ length: 10 }, (_, index) => `t${index}`);

it("takes back the whole action, also what is still on its way", async () => {
  const { snoozed, answers, snooze, answer } = machines();
  const { result, stopped } = snoozeAll(TEN, snooze);
  await answer("t0", "t1");
  // Another action in between does not split the group, and stays.
  showThreadUndoNotice({
    action: "Settled",
    claim: ThreadUndo.begin("settle", "other"),
    failureTitle: "Failed",
    undo: async () => AsyncResult.success(undefined),
  });
  await answer("t5");
  expect(notice()).toMatchObject({ action: "Settled", count: 1 });
  await notice()!.undo();
  // One machine answers late, but Undo still waits for all of it.
  await vi.advanceTimersByTimeAsync(60_000);
  expect(notice()).toMatchObject({ action: "Snoozed", count: 3 });

  void notice()!.undo();
  await vi.advanceTimersByTimeAsync(0);
  expect(stopped).toHaveBeenCalledOnce();
  expect([...snoozed]).toEqual([]);
  // In another order, and one never.
  await answer("t8", "t3", "t2", "t4", "t7");
  expect([...snoozed]).toEqual([]);
  expect(notice()).toBeNull();
  // Six at a time, and three slots were free again before Undo.
  expect([...answers.keys()]).not.toContain("t9");
  await answer("t6");
  expect(await result).toEqual({ failures: [], left: 0 });
});

it("lets the notice go once the action is over", async () => {
  const { snooze, answer } = machines();
  const { result } = snoozeAll(["a", "b"], snooze);
  await answer("a", "b");
  await result;
  expect(notice()).toMatchObject({ action: "Snoozed", count: 2 });
  await vi.advanceTimersByTimeAsync(5_000);
  expect(notice()).toBeNull();
});

it("counts the threads that it leaves alone, and keeps other failures apart", async () => {
  const refused = (code?: string) =>
    AsyncResult.failure(
      Cause.fail(
        new OrchestrationV2DispatchCommandError({
          commandId: CommandId.make("command"),
          commandType: "thread.archive",
          message: "refused",
          ...(code !== undefined && { code }),
        }),
      ),
    );
  const results = {
    ok: AsyncResult.success(undefined),
    left: null,
    busy: refused(THREAD_NOT_IDLE_CODE),
    broken: refused(),
  };
  const { failures, left } = await runForThreads(
    Object.keys(results) as (keyof typeof results)[],
    async (key) => results[key],
  );
  expect([failures.length, left]).toEqual([1, 2]);
});
