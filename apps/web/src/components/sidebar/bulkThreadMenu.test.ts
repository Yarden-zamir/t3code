import { expect, it } from "vite-plus/test";

import type { SidebarThreadSummary } from "../../types";
import { type BulkThreadAction, canTake } from "./groupThreadAction";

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
    thread({ limitRecovery: { runId: "run", resetAt: NOW, autoResume: true } }),
    ["unread", "snooze"],
  ],
  ["a settled one", thread({ settledOverride: "settled" }), ["unread", "snooze", "archive"]],
])("changes %s", (_, target, expected) => {
  const all: BulkThreadAction[] = ["read", "unread", "snooze", "settle", "archive"];
  expect(all.filter((action) => canTake(action, target, NOW))).toEqual(expected);
});
