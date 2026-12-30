import { CommandId } from "@t3tools/contracts/baseSchemas";
import {
  THREAD_GUARD_UNSUPPORTED_CODE,
  THREAD_NOT_IDLE_CODE,
} from "@t3tools/contracts/forkOnlyIfIdle";
import { OrchestrationV2DispatchCommandError } from "@t3tools/contracts/orchestrationV2";
import { EnvironmentRpcUnavailableError } from "@t3tools/client-runtime/rpc";
import * as ThreadUndo from "@t3tools/client-runtime/state/thread-undo";
import * as Cause from "effect/Cause";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

import { MACHINE_ANSWERS_WITHIN_MS, runForThreads } from "../components/sidebar/bulkThreadRun";
import { showThreadUndoNotice, useThreadUndoNotice } from "./showThreadUndoNotice";
import { startThreadUndoBatch, undoProgress } from "./threadUndoBatch";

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

/** Threads that each answer when the test says so, and the ones that are snoozed by now. */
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
    await tick();
  };
  const snoozeAll = (threads: ReadonlyArray<Row>) => {
    const batch = startThreadUndoBatch("snooze", threads.length, showThreadUndoNotice);
    return runForThreads(
      threads,
      ({ key }) => batch.send(key, () => snooze(key)),
      batch.isUndone,
    ).finally(batch.close);
  };
  return { snoozed, answers, snooze, answer, snoozeAll };
}

it("has one notice from the start, and Undo takes back what is still on its way", async () => {
  const { snoozed, answers, answer, snoozeAll } = machines();
  const run = snoozeAll(rows("mac", "a", "b", "c", "d", "e", "f", "g"));
  expect(notice()?.batch).toMatchObject({ total: 7 });
  expect(undoProgress(notice()!)).not.toBeNull();
  await answer("b");
  expect(notice()).toMatchObject({ action: "Snoozed", count: 1 });

  void notice()!.undo();
  await tick();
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
  const { snoozed, answer, snoozeAll } = machines();
  void snoozeAll(rows("mac", "a", "b"));
  void notice()!.undo();
  await tick();
  expect(notice()).toBeNull();
  await answer("a", "b");
  expect([...snoozed]).toEqual([]);
});

it("keeps a single action of the same kind apart", async () => {
  const { snoozed, snooze, answer, snoozeAll } = machines();
  void snoozeAll(rows("mac", "a", "b"));
  await answer("a");
  void snooze("alone");
  await tick();
  await answer("alone");
  expect(notice()).toMatchObject({ count: 1, batch: undefined });
  void notice()!.undo();
  await tick();
  expect([...snoozed]).toEqual(["a"]);
  // The group goes on, and has its own Undo.
  await answer("b");
  expect(notice()).toMatchObject({ count: 2 });
  void notice()!.undo();
  await tick();
  expect([...snoozed]).toEqual([]);
});

it("gives up on a silent machine, reaches the others, and still owns a late answer", async () => {
  const { snoozed, answers, answer, snoozeAll } = machines();
  const run = snoozeAll([...rows("silent", "s1", "s2", "s3", "s4", "s5"), ...rows("mac", "m1")]);
  await answer("m1");
  await tick(MACHINE_ANSWERS_WITHIN_MS);
  const left = await run;
  expect(left.map(({ thread, why }) => [thread.key, why])).toEqual([
    ["s1", "unknown"],
    ["s5", "unreachable"],
    ["s2", "unknown"],
    ["s3", "unknown"],
    ["s4", "unknown"],
  ]);
  expect(answers.has("s5")).toBe(false);
  // The notice goes like any other, and does not hold up the ones beside it.
  expect(undoProgress(notice()!)).toBeNull();
  await tick(5_000);
  expect(notice()).toBeNull();
  await answer("s3");
  expect(notice()).toMatchObject({ action: "Snoozed", count: 2 });
  void notice()!.undo();
  await tick();
  expect([...snoozed]).toEqual([]);
  // One more that comes after Undo.
  await answer("s1");
  expect([...snoozed]).toEqual([]);
});

it("lets the notice of a single action expire while a group still runs", async () => {
  const { snooze, answer, snoozeAll } = machines();
  void snoozeAll(rows("mac", "a"));
  void snooze("alone");
  await tick();
  await answer("alone");
  await tick(5_000);
  expect(notice()?.batch).toMatchObject({ total: 1 });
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
  for (const why of ["busy", "outdated", "unreachable", "unknown", "changed"])
    expect(reasons.get(why)).toBe(why);
  expect(reasons.get("broken")).toMatchObject({ error: { message: "refused" } });
});
