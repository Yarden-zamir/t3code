import { EnvironmentId, ProjectId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { UpNextMark, UpNextRules, UpNextTabs } from "@t3tools/contracts/forkUpNext";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import { buildThreadRuleContext } from "./threadRules.ts";
import {
  buildUpNext,
  confirmsUpNextStop,
  keepNext,
  upNextEvent,
  upNextStep,
  type UpNextInput,
  type UpNextThread,
} from "./upNext.ts";

const environmentId = EnvironmentId.make("mac");
const NOW = "2026-12-27T12:00:00.000Z";
const at = (minutesAgo: number) =>
  DateTime.formatIso(DateTime.makeUnsafe(Date.parse(NOW) - minutesAgo * 60_000));
const ms = (minutesAgo: number) => Date.parse(at(minutesAgo));
const key = (id: string) => `mac:${id}`;

/** A thread that ended a run `minutesAgo`, last opened long before that. */
const done = (id: string, minutesAgo: number, more: Partial<UpNextThread> = {}): UpNextThread =>
  ({
    environmentId,
    id: ThreadId.make(id),
    projectId: ProjectId.make("project"),
    title: id,
    providerInstanceId: "codex",
    pendingBackgroundTasks: [],
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    pendingSubagentRequest: null,
    runtime: null,
    latestRun: {
      runId: RunId.make(`run-${id}-${minutesAgo}`),
      status: "completed",
      requestedAt: null,
      startedAt: null,
      completedAt: at(minutesAgo),
      assistantMessageId: null,
    },
    lastVisitedAt: at(1_000),
    opens: { openedAt: ms(1_000), score: 1, picks: [] },
    archivedAt: null,
    settledAt: null,
    settledOverride: null,
    snoozedUntil: null,
    snoozedAt: null,
    source: { createdBy: "user", pendingRuntimeRequest: null },
    ...more,
  }) as unknown as UpNextThread;

const approval = (id: string, minutesAgo: number, more: Partial<UpNextThread> = {}) =>
  done(id, 500, {
    hasPendingApprovals: true,
    source: {
      createdBy: "user",
      pendingRuntimeRequest: {
        id: `request-${id}-${minutesAgo}`,
        kind: "command",
        createdAt: DateTime.makeUnsafe(at(minutesAgo)),
      },
    } as never,
    ...more,
  });
const seen = (thread: UpNextThread): UpNextThread => ({ ...thread, lastVisitedAt: NOW });

let order = 0;
const mark = (
  thread: UpNextThread,
  place: "top" | "bottom" | "removed",
  minutesAgo = 1,
  more: Partial<UpNextMark> = {},
): [string, UpNextMark] => [
  key(thread.id),
  {
    place,
    placedAt: ms(minutesAgo),
    order: ++order,
    event: upNextEvent(thread, [], NOW).id,
    ...more,
  },
];

const list = (threads: UpNextThread[], more: Partial<UpNextInput> = {}) =>
  buildUpNext({
    threads,
    marks: new Map(),
    helperRequests: new Map(),
    rules: { rows: null, leaveOut: [] },
    context: buildThreadRuleContext([], NOW),
    tabs: "first",
    inOpenTab: () => true,
    tabIdOf: () => "default",
    openThreadKey: null,
    ...more,
  });
const ids = (entries: ReadonlyArray<{ readonly thread: UpNextThread }>) =>
  entries.map((entry) => entry.thread.id as string);

describe("buildUpNext", () => {
  it("puts requests first and the longest wait first, and leaves seen threads out", () => {
    const threads = [done("b", 10), done("a", 40), seen(done("read", 5)), approval("ask", 2)];
    expect(ids(list(threads))).toEqual(["ask", "a", "b"]);
    expect(ids(list(threads, { openThreadKey: key("ask") }))).toEqual(["a", "b"]);
  });

  it("orders top marks, rows and bottom marks, with persons before agents on top", () => {
    const [a, b, c, d, e] = ["a", "b", "c", "d", "e"].map((id, n) => done(id, 50 - n)) as [
      UpNextThread,
      UpNextThread,
      UpNextThread,
      UpNextThread,
      UpNextThread,
    ];
    const marks = new Map([
      mark(a, "bottom"),
      mark(d, "top"),
      mark(seen(e), "top"),
      mark(c, "top", 1, { agent: ThreadId.make("agent") }),
    ]);
    expect(ids(list([a, b, c, d, seen(e)], { marks }))).toEqual(["e", "d", "c", "b", "a"]);
  });

  it("uses a place up when the thread is opened after it, also on another device", () => {
    const opened = seen(done("a", 50, { opens: { openedAt: ms(1), score: 1, picks: [] } }));
    expect(ids(list([opened], { marks: new Map([mark(opened, "top", 5)]) }))).toEqual([]);
    expect(ids(list([opened], { marks: new Map([mark(opened, "bottom", 0)]) }))).toEqual(["a"]);
  });

  it("keeps a removed thread out until it has news, also after a visit", () => {
    const first = done("a", 50);
    const marks = new Map([mark(first, "removed", 5)]);
    const visited = { ...first, opens: { openedAt: ms(1), score: 1, picks: [] } };
    expect(ids(list([visited], { marks }))).toEqual([]);
    expect(ids(list([done("a", 3)], { marks }))).toEqual(["a"]);
  });

  it("lifts a thread from the bottom for a new request, but not for a new result", () => {
    const thread = done("a", 50);
    const marks = new Map([mark(thread, "bottom", 5)]);
    const other = done("b", 1);
    expect(ids(list([done("a", 2), other], { marks }))).toEqual(["b", "a"]);
    expect(ids(list([approval("a", 2), other], { marks }))).toEqual(["a", "b"]);
    // No row takes requests: the place by hand stays, so the thread is not lost.
    const rules: UpNextRules = {
      rows: [
        {
          id: "x",
          name: "x",
          on: true,
          rules: [{ field: "status", operator: "is", values: ["done"] }],
        },
      ],
      leaveOut: [],
    };
    expect(ids(list([approval("a", 2), other], { marks, rules }))).toEqual(["b", "a"]);
  });

  it("drops a snoozed thread and its mark, and lists it as woken after its requests", () => {
    const asleep = done("a", 50, { snoozedAt: at(5), snoozedUntil: "2026-12-27T13:00:00.000Z" });
    const marks = new Map([mark(asleep, "top", 10)]);
    expect(ids(list([asleep], { marks }))).toEqual([]);
    const awake = { ...asleep, snoozedUntil: at(1) };
    expect(ids(list([awake, done("b", 80), approval("ask", 2)], { marks }))).toEqual([
      "ask",
      "a",
      "b",
    ]);
  });

  it("lists the parent of a helper that asks, with the wait of the helper", () => {
    const parent = done("parent", 500, { pendingSubagentRequest: "approval" });
    const helperRequests = new Map([[key("parent"), [{ id: "h", at: ms(7) }]]]);
    const [entry] = list([parent], { helperRequests });
    expect(entry).toMatchObject({ asks: true, since: ms(7), wait: "mac:parent|request:h" });
  });

  it("lists a terminal that rings as a question, with the wait since the bell", () => {
    const bell = done("shell", 500, {
      terminal: {
        status: "running",
        running: true,
        failedAt: null,
        attention: { kind: "bell", at: at(4) },
      } as never,
    });
    const [entry] = list([bell, done("a", 90)]);
    expect(entry).toMatchObject({ key: key("shell"), asks: true, since: ms(4) });
  });

  it("finishes the open tab first, and divides nothing in a tab of all threads", () => {
    const threads = [done("shop-1", 10), approval("infra-1", 30), done("shop-2", 5)];
    const inTabs = (tabs: UpNextTabs, openTabId: string | null) =>
      ids(
        list(threads, {
          tabs,
          tabIdOf: (thread) => thread.id.split("-")[0]!,
          inOpenTab: (thread) => openTabId === null || thread.id.startsWith(openTabId),
        }),
      );
    expect(inTabs("first", "shop")).toEqual(["shop-1", "shop-2", "infra-1"]);
    expect(inTabs("all", "shop")).toEqual(["infra-1", "shop-1", "shop-2"]);
    expect(inTabs("first", null)).toEqual(["infra-1", "shop-1", "shop-2"]);
  });

  it("leaves threads out of the rows only, and matches nothing with a rule it does not know", () => {
    const thread = done("a", 50);
    const title = { field: "title", operator: "is", values: ["a"] };
    const leaveOut: UpNextRules = { rows: null, leaveOut: [title] };
    expect(ids(list([thread], { rules: leaveOut }))).toEqual([]);
    expect(ids(list([thread], { rules: leaveOut, marks: new Map([mark(thread, "top")]) }))).toEqual(
      ["a"],
    );
    const future = {
      id: "f",
      name: "f",
      on: true,
      rules: [title, { field: "mood", operator: "is", values: ["x"] }],
    };
    expect(ids(list([thread], { rules: { rows: [future], leaveOut: [] } }))).toEqual([]);
  });
});

describe("the next key", () => {
  const view = (threads: UpNextThread[], kept: string | null, left: string[] = []) => {
    const entries = list(threads);
    const waits = entries.filter((entry) => left.includes(entry.thread.id)).map(({ wait }) => wait);
    return keepNext(entries, kept, new Set(waits));
  };

  it("keeps the next thread when something more urgent arrives", () => {
    const kept = view([done("a", 10), approval("ask", 1)], key("a"));
    expect([ids(kept.entries), kept.next?.thread.id, kept.kept]).toEqual([["a", "ask"], "a", true]);
    expect(view([done("a", 10)], key("gone")).kept).toBe(false);
  });

  it("stops at a request until the second press, also on the next visit", () => {
    const some = view([done("a", 10)], null);
    const step = (open: { asks: boolean } | null) =>
      upNextStep({ view: some, tabs: "first", open });
    expect(step({ asks: true })).toEqual({
      kind: "stop",
      stop: { kind: "later" },
    });
    expect(step({ asks: false })).toEqual({ kind: "open", key: key("a") });
    expect([0, 499, 500].map((now) => confirmsUpNextStop(0, now))).toEqual([false, false, true]);
    expect(confirmsUpNextStop(null, 9_999)).toBe(false);
  });

  it("ends the round when only threads for later are left, instead of going in a circle", () => {
    const open = { asks: false };
    const round = view([approval("a", 3), approval("b", 2)], null, ["a", "b"]);
    expect(upNextStep({ view: round, tabs: "first", open })).toEqual({
      kind: "stop",
      stop: { kind: "again", count: 2 },
    });
    // A new request of a thread that was left for later is a new wait.
    const entries = list([approval("a", 1), approval("b", 2)]);
    const left = new Set(list([approval("a", 3), approval("b", 2)]).map(({ wait }) => wait));
    expect(keepNext(entries, null, left).next?.thread.id).toBe("a");
    const empty = view([], null);
    expect(upNextStep({ view: empty, tabs: "first", open })).toMatchObject({
      stop: { kind: "newThread" },
    });
    expect(upNextStep({ view: empty, tabs: "first", open: null })).toEqual({ kind: "nothing" });
  });

  it("stops between tabs only with one tab at a time", () => {
    const entries = list([done("infra", 5)], { inOpenTab: () => false, tabIdOf: () => "infra" });
    const step = (tabs: UpNextTabs) =>
      upNextStep({
        view: keepNext(entries, null, new Set()),
        tabs,
        open: { asks: false },
      });
    expect(step("first")).toMatchObject({ kind: "open" });
    expect(step("one")).toEqual({
      kind: "stop",
      stop: { kind: "tab", key: key("infra"), tabId: "infra" },
    });
  });
});
