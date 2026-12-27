import { EnvironmentId, ProjectId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { UpNextMark, UpNextRules, UpNextTabs } from "@t3tools/contracts/forkUpNext";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import { type LiveRequest, openRequests } from "./openRequests.ts";
import { buildThreadRuleContext } from "./threadRules.ts";
import {
  buildUpNext,
  isOpenThreadKnown,
  isUpNextNews,
  keepNext,
  upNextEvent,
  upNextMove,
  type UpNextReason,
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
    event: upNextEvent(thread, [], NOW).id,
    ...more,
  },
];

const list = (threads: UpNextThread[], more: Partial<UpNextInput> = {}) =>
  buildUpNext({
    threads,
    marks: new Map(),
    helpers: new Map(),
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

const requests = (...open: string[]) =>
  upNextEvent(
    done("a", 1),
    [],
    NOW,
    open.map((id) => ({ id, at: ms(1), kind: "approval", isOpen: true })),
  ).id;

describe("openRequests", () => {
  const live = (id: string, isOpen = true): LiveRequest => ({
    id,
    at: ms(1),
    kind: "input",
    isOpen,
  });
  const login = (id: string, taskId: string) =>
    done(id, 1, {
      pendingBackgroundTasks: [
        { kind: "command", taskId, needsUserAction: true, needsUserActionAt: at(3) },
      ] as never,
    });
  const guests = (count: number) => done("a", 1, { pendingGuestMessageCount: count });
  const helped = done("a", 1, { pendingSubagentRequest: "approval" });
  const listed = approval("a", 2);

  // Either side can know a request first, and an answer counts as soon as the transcript has it.
  it.each<[string, Parameters<typeof openRequests>, string[]]>([
    ["nothing", [done("a", 1), []], []],
    ["one that only the list shows", [listed, []], ["request-a-2"]],
    ["one that only the transcript shows", [done("a", 1), [], [live("r1")]], ["r1"]],
    ["one that both show", [listed, [], [live("request-a-2")]], ["request-a-2"]],
    [
      "an older one that the list leaves out",
      [listed, [], [live("request-a-2"), live("r0")]],
      ["request-a-2", "r0"],
    ],
    ["an answered one that the list still shows", [listed, [], [live("request-a-2", false)]], []],
    ["one of a helper", [helped, [approval("h", 7)]], ["request-h-7"]],
    ["an answered one of a helper", [helped, [approval("h", 7)], [live("request-h-7", false)]], []],
    ["a helper that is not loaded", [helped, []], ["helper"]],
    ["two messages of a guest", [guests(2), []], ["guest:1", "guest:2"]],
    ["the message of a guest by its id", [guests(1), [], [live("g7")]], ["guest:1", "g7"]],
    ["a login that only the user can finish", [login("a", "t1"), []], [`action:a:t1:${at(3)}`]],
    ["the login of a helper", [helped, [login("h", "t2")]], [`action:h:t2:${at(3)}`]],
    [
      "a login beside a question",
      [{ ...listed, pendingBackgroundTasks: login("a", "t1").pendingBackgroundTasks }, []],
      ["request-a-2", `action:a:t1:${at(3)}`],
    ],
    // The transcript names the card by its item, and so does the list.
    [
      "a secret card before the list has it",
      [done("a", 1), [], [live("item-secret")]],
      ["item-secret"],
    ],
  ])("%s", (_, args, expected) =>
    expect(openRequests(...args).map(({ id }) => id)).toEqual(expected),
  );

  it("tells ids apart that end the same", () => {
    const end = "production-deployment-credential-request";
    expect(isUpNextNews(requests(`secret:1:${end}`), requests(`secret:2:${end}`))).toBe(true);
  });
});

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
      mark(seen(e), "top", 0.5),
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
    const helpers = new Map([[key("parent"), [approval("h", 7)]]]);
    const [entry] = list([parent], { helpers });
    expect(entry).toMatchObject({
      waitsFor: "approval",
      since: ms(7),
      event: requests("request-h-7"),
    });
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
    expect(entry).toMatchObject({ key: key("shell"), waitsFor: "input", since: ms(4) });
  });

  it("keeps the place of a result when a scheduled check after it says nothing", () => {
    const checked = done("checked", 1, {
      source: {
        createdBy: "user",
        pendingRuntimeRequest: null,
        latestRunQuiet: true,
        lastResultAt: DateTime.makeUnsafe(at(60)),
      } as never,
    });
    expect(ids(list([done("a", 30), checked]))).toEqual(["checked", "a"]);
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

describe("upNextMove", () => {
  const listOf = (...entries: ReadonlyArray<{ thread: UpNextThread; elsewhere?: boolean }>) =>
    list(
      entries.map(({ thread }) => thread),
      {
        inOpenTab: (thread) =>
          !entries.some((entry) => entry.thread.id === thread.id && entry.elsewhere),
        tabIdOf: () => "infra",
      },
    );
  const a = { thread: done("a", 10) };
  const elsewhere = { thread: done("far", 5), elsewhere: true };
  const quiet = { key: key("open"), event: "ended:1", waitsFor: null };
  const asking = { key: key("open"), event: requests("r1"), waitsFor: "approval" as const };
  const from = key("open");
  const press = (confirms = false): UpNextReason => ({ kind: "press", confirms, from });
  const sent = (answers: string | null = null): UpNextReason => ({ kind: "sent", answers, from });
  const parked = (...keys: string[]): UpNextReason => ({
    kind: "parked",
    keys: new Set(keys),
    from,
  });
  const later = (id: string): UpNextReason => ({ kind: "later", key: key(id), from });
  const leftA = new Map([[key("a"), listOf(a)[0]!.event]]);
  type State = Parameters<typeof upNextMove>[1];
  const move = (
    reason: UpNextReason,
    open: State["open"],
    entries: State["view"]["entries"],
    {
      left = new Map(),
      tabs = "first",
      isKnown = true,
    }: Partial<Pick<State, "left" | "tabs" | "isKnown">> = {},
  ) => {
    const { to } = upNextMove(reason, {
      view: keepNext(entries, null, left),
      left,
      tabs,
      open,
      routeKey: from,
      isKnown,
    });
    return to.kind === "thread" ? to.key : to.kind === "stay" ? (to.stop?.kind ?? "stay") : to.kind;
  };

  // Section 3 of the design. "later", "tab", "again" and "newThread" as a stop ask for a second press.
  it.each<[string, string, string]>([
    ["a press goes on", move(press(), quiet, listOf(a)), key("a")],
    [
      "no press leaves a thread that still loads",
      move(press(true), null, listOf(a), { isKnown: false }),
      "stay",
    ],
    ["nor does a sent message", move(sent(), quiet, listOf(a), { isKnown: false }), "stay"],
    ["but settling it goes on", move(parked(), quiet, listOf(a), { isKnown: false }), key("a")],
    ["a press at a request stays", move(press(), asking, listOf(a)), "later"],
    ["the second press leaves it", move(press(true), asking, listOf(a)), key("a")],
    ["the second press at the last request stays", move(press(true), asking, []), "newThread"],
    [
      "after leaving the last request the key means the end",
      move(press(true), asking, [], { left: new Map([[asking.key, asking.event]]) }),
      "newThread",
    ],
    [
      "and it goes through the others left for later",
      move(press(true), asking, listOf(a), {
        left: new Map([...leftA, [asking.key, asking.event]]),
      }),
      key("a"),
    ],
    ["a sent message goes on", move(sent(), quiet, listOf(a)), key("a")],
    ["a sent message stays at the end", move(sent(), quiet, []), "stay"],
    [
      "a sent message stays at a request that it did not answer",
      move(sent(), asking, listOf(a)),
      "stay",
    ],
    ["a sent answer goes on", move(sent("r1"), asking, listOf(a)), key("a")],
    [
      "a sent answer stays while another request is open",
      move(sent("r1"), { ...asking, event: requests("r1", "r2") }, listOf(a)),
      "stay",
    ],
    [
      "a message from a side chat stays",
      move({ ...sent(), from: key("side") }, quiet, listOf(a)),
      "stay",
    ],
    [
      "a press in a side chat stays",
      move({ ...press(true), from: key("side") }, asking, listOf(a)),
      "stay",
    ],
    ["Later goes on", move(later("open"), asking, listOf(a)), key("a")],
    [
      "Later of a thread that is not open any more does nothing",
      move(later("other"), asking, listOf(a)),
      "stay",
    ],
    [
      "settling several goes to none of them",
      move(parked(key("a")), quiet, listOf(a, elsewhere)),
      key("far"),
    ],
    ["settling at the end opens a new thread", move(parked(), quiet, []), "newThread"],
    [
      "only threads for later end the round",
      move(press(), quiet, listOf(a), { left: leftA }),
      "again",
    ],
    [
      "the second press goes through them again",
      move(press(true), quiet, listOf(a), { left: leftA }),
      key("a"),
    ],
    ["the end asks before a new thread", move(press(), quiet, []), "newThread"],
    [
      "one tab at a time stops at the border",
      move(press(), quiet, listOf(elsewhere), { tabs: "one" }),
      "tab",
    ],
    ["and so does a sent message", move(sent(), quiet, listOf(elsewhere), { tabs: "one" }), "tab"],
    [
      "the second press crosses it",
      move(press(true), quiet, listOf(elsewhere), { tabs: "one" }),
      key("far"),
    ],
    ["this tab first crosses without a stop", move(press(), quiet, listOf(elsewhere)), key("far")],
    ["a new thread goes on", move(press(), null, listOf(a)), key("a")],
    ["a new thread at the end stays", move(press(), null, []), "stay"],
  ])("%s", (_, actual, expected) => expect(actual).toBe(expected));

  it("keeps the next thread when something more urgent arrives", () => {
    const kept = keepNext(list([done("a", 10), approval("ask", 1)]), key("a"), new Map());
    expect([ids(kept.entries), kept.next?.thread.id, kept.kept]).toEqual([["a", "ask"], "a", true]);
  });

  it("brings a thread back for a new request, but not when one of several is answered", () => {
    const both = "requests:r1,r2";
    expect(isUpNextNews("requests:r2", both)).toBe(false);
    // The clock of another machine can be behind, so the time of a request says nothing.
    expect(isUpNextNews("requests:r0,r1", both)).toBe(true);
    const left = new Map([[key("a"), requests("request-a-3")]]);
    expect(keepNext(list([approval("a", 3)]), null, left).next).toBeNull();
    expect(keepNext(list([approval("a", 1)]), null, left).next?.thread.id).toBe("a");
  });
});

it.each([
  ["listed and loaded", { isListed: true, isLoaded: true, phase: "connected" }, true],
  ["still loading after a reload", { isListed: true, isLoaded: false, phase: "connected" }, false],
  ["not listed yet", { isListed: false, isLoaded: true, phase: "connecting" }, false],
  ["loaded on a machine that is away", { isListed: true, isLoaded: true, phase: "offline" }, true],
  [
    "never loaded, on a machine that is away",
    { isListed: false, isLoaded: false, phase: "reconnecting" },
    true,
  ],
] as const)("knows the open thread: %s", (_, thread, expected) =>
  expect(isOpenThreadKnown(thread)).toBe(expected),
);
