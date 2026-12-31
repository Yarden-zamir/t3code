import { EnvironmentId, ProjectId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";

import type { EnvironmentThreadShell } from "../state/models.ts";
import { buildUpNextListLayout, buildUpNextListRows } from "./upNextList.ts";

const environmentId = EnvironmentId.make("mac");
const NOW = "2026-12-27T12:00:00.000Z";

const thread = (id: string, more: Partial<EnvironmentThreadShell> = {}) =>
  ({
    environmentId,
    id: ThreadId.make(id),
    projectId: ProjectId.make("project"),
    title: id,
    pendingBackgroundTasks: [],
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    pendingSubagentRequest: null,
    runtime: null,
    latestRun: {
      runId: RunId.make(`run-${id}`),
      status: "completed",
      requestedAt: null,
      startedAt: null,
      completedAt: "2026-12-27T11:00:00.000Z",
      assistantMessageId: null,
    },
    createdAt: "2026-12-27T10:00:00.000Z",
    updatedAt: "2026-12-27T11:00:00.000Z",
    lastVisitedAt: NOW,
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    snoozedUntil: null,
    snoozedAt: null,
    pinnedAt: null,
    lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: ThreadId.make(id) },
    source: { createdBy: "user", pendingRuntimeRequest: null },
    ...more,
  }) as unknown as EnvironmentThreadShell;

const working = { runtime: { status: "running" } } as Partial<EnvironmentThreadShell>;
const settled = { settledOverride: "settled", settledAt: NOW } as Partial<EnvironmentThreadShell>;

function rowsOf(
  threads: ReadonlyArray<EnvironmentThreadShell>,
  order: ReadonlyArray<string>,
  expanded: { quiet?: boolean; working?: boolean; waiting?: boolean; settled?: boolean } = {},
) {
  const layout = buildUpNextListLayout(
    {
      threads,
      environmentId: null,
      now: NOW,
      workingShelfExpanded: expanded.working === true,
      settledShelfExpanded: expanded.settled === true,
    },
    {
      order: order.map((id) => `mac:${id}`),
      quietExpanded: expanded.quiet === true,
      waitingExpanded: expanded.waiting === true,
      ignoresRead: true,
    },
  );
  return buildUpNextListRows(layout, {
    ...layout,
    pendingTasks: [],
    workingShelfExpanded: expanded.working === true,
    settledShelfExpanded: expanded.settled === true,
  }).map((row) =>
    row.type === "list-thread"
      ? (row.item.thread.id as string)
      : "count" in row
        ? `${row.type}:${row.count}`
        : row.type,
  );
}

describe("Up next as a phone list", () => {
  const threads = [
    thread("a"),
    thread("idle"),
    thread("b"),
    thread("busy", { ...working, pinnedAt: NOW }),
    thread("old", settled),
  ];

  it("keeps the order of the round on top and puts every other thread in one shelf", () => {
    expect(rowsOf(threads, ["b", "a"])).toEqual([
      "b",
      "a",
      "list-quiet-shelf:1",
      "list-working-shelf:1",
      "list-settled-shelf:1",
    ]);
  });

  it("shows the threads of an open shelf below its own header", () => {
    expect(rowsOf(threads, ["b", "a"], { quiet: true, working: true, settled: true })).toEqual([
      "b",
      "a",
      "list-quiet-shelf:1",
      "idle",
      "list-working-shelf:1",
      "busy",
      "list-settled-shelf:1",
      "old",
    ]);
  });

  it("puts the waiting threads below the working ones, with or without those", () => {
    const waits = thread("waits", { ...working, blockedOnThreadWait: true } as never);
    const all = [...threads, waits];
    const open = { working: true, waiting: true };
    expect(rowsOf(all, ["b", "a"], open)).toEqual([
      "b",
      "a",
      "list-quiet-shelf:1",
      "list-working-shelf:1",
      "busy",
      "list-waiting-shelf:1",
      "waits",
      "list-settled-shelf:1",
    ]);
    expect(rowsOf([thread("a"), waits, thread("old", settled)], ["a"], open)).toEqual([
      "a",
      "list-waiting-shelf:1",
      "waits",
      "list-settled-shelf:1",
    ]);
  });

  it("starts with the shelves when nothing waits", () => {
    expect(rowsOf(threads.slice(3), [])).toEqual(["list-working-shelf:1", "list-settled-shelf:1"]);
  });

  it("shows the time of a result that nobody opened, because no row says Done", () => {
    const threads = [thread("new", { lastVisitedAt: "2026-12-27T10:30:00.000Z" })];
    const upNext = { order: ["mac:new"], quietExpanded: false, waitingExpanded: false };
    const timeOf = (ignoresRead: boolean) => {
      const layout = buildUpNextListLayout(
        { threads, environmentId: null, now: NOW },
        { ...upNext, ignoresRead },
      );
      const [row] = buildUpNextListRows(layout, { ...layout, pendingTasks: [] });
      return row?.type === "list-thread" ? row.timeLabel : null;
    };
    expect(timeOf(true)).not.toBe("");
    expect(timeOf(false)).toBe("");
  });

  it("leaves out a thread of the round that is gone", () => {
    expect(rowsOf([thread("a")], ["gone", "a"])).toEqual(["a"]);
  });
});
