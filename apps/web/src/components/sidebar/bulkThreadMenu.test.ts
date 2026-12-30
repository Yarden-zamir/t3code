import * as AsyncResult from "effect/reactivity/AsyncResult";
import { mSource } from "gt-react";
import { expect, it } from "vite-plus/test";

import type { SidebarThreadSummary } from "../../types";
import {
  type BulkThreadAction,
  canTake,
  isAsLeft,
  leftNotice,
  settleTogether,
  undoNotice,
} from "./groupThreadAction";

const NOW = "2026-12-28T20:00:00.000Z";
const thread = (more: object = {}) =>
  ({
    providerInstanceId: "codex",
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    pendingSubagentRequest: null,
    runtime: null,
    latestRun: { status: "completed", completedAt: "2026-12-28T19:00:00.000Z" },
    lastVisitedAt: NOW,
    settledOverride: null,
    source: { pendingRuntimeRequest: null },
    ...more,
  }) as unknown as SidebarThreadSummary;

// One click changes a whole group, so it must not hide a thread that works or asks something.
it.each<[string, SidebarThreadSummary, BulkThreadAction[]]>([
  ["one that was read", thread(), ["unread", "snooze", "settle", "archive"]],
  [
    "one with a new result",
    thread({ lastVisitedAt: "2026-12-28T18:00:00.000Z" }),
    ["read", "snooze", "settle", "archive"],
  ],
  ["one that works", thread({ runtime: { status: "running" } }), ["snooze"]],
  [
    "one with queued work",
    thread({ runtime: { status: "queued", activeRunId: null } }),
    ["unread"],
  ],
  ["one with a message of a guest", thread({ pendingGuestMessageCount: 1 }), ["unread"]],
  [
    "one with work in the background",
    thread({ pendingBackgroundTasks: [{ kind: "command", taskId: "t" }] }),
    ["unread", "snooze"],
  ],
  ["one that works on another machine", thread({ remoteWorking: true }), ["unread", "snooze"]],
  ["one that waits for an approval", thread({ hasPendingApprovals: true }), ["unread"]],
  [
    "one that asks",
    thread({ hasPendingUserInput: true, runtime: { status: "running" } }),
    ["snooze"],
  ],
  [
    "one that was stopped",
    thread({ latestRun: { status: "interrupted", completedAt: NOW } }),
    ["snooze", "settle", "archive"],
  ],
  [
    "one whose queued message Stop held back",
    thread({
      latestRun: { status: "interrupted", completedAt: NOW },
      source: { pendingRuntimeRequest: null, handoffBlocked: true },
    }),
    ["snooze"],
  ],
  [
    "one that goes on by itself after a usage limit",
    thread({
      latestRun: { runId: "run", status: "completed", completedAt: "2026-12-28T19:00:00.000Z" },
      limitRecovery: { runId: "run", resetAt: NOW, autoResume: true },
    }),
    ["unread", "snooze"],
  ],
  ["a settled one", thread({ settledOverride: "settled" }), ["unread", "snooze", "archive"]],
])("changes %s", (_, target, expected) => {
  const all: BulkThreadAction[] = ["read", "unread", "snooze", "settle", "archive"];
  expect(all.filter((action) => canTake(action, target, NOW))).toEqual(expected);
});

it("Undo takes back only a thread that is as the action left it", () => {
  const until = "2027-01-01T09:00:00.000Z";
  const settled = { settledOverride: "settled", snoozedUntil: null, archivedAt: null };
  const snoozed = { settledOverride: null, snoozedUntil: until, archivedAt: null };
  const check = (action: BulkThreadAction, now: object | null) =>
    isAsLeft(action, now === null ? null : thread(now), until);
  expect([check("settle", settled), check("snooze", snoozed), check("archive", null)]).toEqual([
    true,
    true,
    true,
  ]);
  // Another machine woke, snoozed, pinned, archived or brought back the thread meanwhile.
  expect([
    check("settle", { ...settled, settledOverride: "active" }),
    check("settle", { ...settled, pinnedAt: NOW }),
    check("settle", null),
    check("snooze", { ...snoozed, snoozedUntil: "2027-02-01T09:00:00.000Z" }),
    check("snooze", { ...snoozed, settledOverride: "settled" }),
    check("archive", snoozed),
  ]).toEqual([false, false, false, false, false, false]);
});

it("keeps the guard for a selection of which one thread is left", async () => {
  const sent: unknown[] = [];
  const settle = settleTogether(
    async ({ group, act }) => {
      for (const member of group) await act(member);
    },
    async (ref, options) => {
      sent.push([ref.threadId, options]);
      return AsyncResult.success(undefined);
    },
  );
  const last = thread({ environmentId: "mac", id: "last" });
  const settled = settle([undefined, last], true)!;
  expect((await settled("mac:last"))._tag).toBe("Success");
  // One that went away gives no answer to the ordinary settle either.
  expect((await settled("mac:gone"))._tag).toBe("Failure");
  expect(sent).toEqual([["last", { onlyIfIdle: true }]]);
  expect(settle([last], false)).toBeUndefined();
});

it("says nothing about the state of a thread whose Undo did not finish", () => {
  const left = ["a", "b", "c", "d"].map((title) => ({
    thread: thread({ title }),
    why: "unknown" as const,
  }));
  expect(leftNotice("settle", left, 9, mSource).description).toBe(
    "a, b, c +1: Their machine did not answer. They may still be settled.",
  );
  expect(undoNotice(left, mSource)).toEqual({
    type: "info",
    title: "Undo did not finish",
    description: "a, b, c +1: Their machine did not answer.",
  });
});
