import { EnvironmentId, ProjectId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { UpNextRules, UpNextTabs } from "@t3tools/contracts/forkUpNext";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import { type LiveRequest, openRequests } from "./openRequests.ts";
import { buildThreadRuleContext } from "./threadRules.ts";
import {
  buildUpNext,
  DEFAULT_UP_NEXT_ROWS,
  groupOutsideUpNext,
  isOpenThreadKnown,
  isUpNextNews,
  upNextEvent,
  upNextMove,
  type UpNextReason,
  type UpNextInput,
  type UpNextThread,
} from "./upNext.ts";
import { belowCursor, followRound, moveInRound, movePick, NEW_ROUND } from "./upNextRound.ts";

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
    archivedAt: null,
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

const list = (threads: UpNextThread[], more: Partial<UpNextInput> = {}) =>
  buildUpNext({
    threads,
    helpers: new Map(),
    drafts: new Set(),
    ignoresRead: false,
    pinnedFirst: true,
    rules: { rows: null, leaveOut: [] },
    context: buildThreadRuleContext([], NOW),
    tabs: "first",
    inOpenTab: () => true,
    tabIdOf: () => "default",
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
  });

  it("drops a snoozed thread, and lists it as woken after its requests", () => {
    const asleep = done("a", 50, { snoozedAt: at(5), snoozedUntil: "2026-12-27T13:00:00.000Z" });
    expect(ids(list([asleep]))).toEqual([]);
    const awake = { ...asleep, snoozedUntil: at(1) };
    expect(ids(list([awake, done("b", 80), approval("ask", 2)]))).toEqual(["ask", "a", "b"]);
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

  it("lists an unsent message after everything else, also of a thread that a rule leaves out", () => {
    const threads = [seen(done("draft", 90)), done("a", 10), seen(done("read", 5))];
    const drafts = new Set([key("draft"), key("a")]);
    expect(ids(list(threads, { drafts }))).toEqual(["a", "draft"]);
    const leaveOut = [{ field: "title", operator: "is", values: ["draft"] }];
    expect(ids(list(threads, { drafts, rules: { rows: null, leaveOut } }))).toEqual(["a", "draft"]);
    const settled = seen(done("draft", 90, { settledOverride: "settled" }));
    expect(ids(list([settled], { drafts }))).toEqual([]);
  });

  it("keeps a thread until the user decides, when reading does not count", () => {
    const stopped = { ...done("stopped", 3).latestRun!, status: "interrupted" as const };
    const threads = [
      seen(done("read", 50)),
      approval("ask", 2),
      seen(done("stopped", 3, { latestRun: stopped })),
      done("works", 9, { runtime: { status: "running" } as never }),
      seen(done("pinned", 40, { pinnedAt: at(900) })),
      done("news", 30, { pinnedAt: at(900) }),
      seen(done("settled", 20, { settledOverride: "settled" })),
    ];
    expect(ids(list(threads))).toEqual(["news", "ask"]);
    // Pinned threads wait like all others, before them.
    expect(ids(list(threads, { ignoresRead: true }))).toEqual([
      "pinned",
      "news",
      "ask",
      "read",
      "stopped",
    ]);
  });

  it("keeps out what a rule or a row that is off leaves out, also when reading does not count", () => {
    const threads = [seen(done("a", 50)), seen(done("b", 40))];
    const title = (value: string) => [{ field: "title", operator: "is", values: [value] }];
    const rows = [
      { id: "off", name: "off", on: false, rules: title("a") },
      { id: "on", name: "on", on: true, rules: title("nothing") },
    ];
    expect(ids(list(threads, { ignoresRead: true, rules: { rows, leaveOut: [] } }))).toEqual(["b"]);
    expect(
      ids(
        list(threads, {
          ignoresRead: true,
          rules: { rows: null, leaveOut: title("b") },
        }),
      ),
    ).toEqual(["a"]);
  });

  it("lists no thread that an agent works on, whatever row takes it, when reading does not count", () => {
    const runs = { runtime: { status: "running" } as never };
    const woke = { snoozedAt: at(9), snoozedUntil: at(5) };
    const threads = [
      done("woke", 9, { ...runs, ...woke }),
      done("remote", 9, { remoteWorking: true }),
      done("pinned", 9, { ...runs, ...woke, pinnedAt: at(900) }),
      approval("asks", 2, runs),
    ];
    expect(ids(list(threads, { ignoresRead: true }))).toEqual(["asks"]);
    // The row for woken threads is off, and the one for finished threads does not take them over.
    const rows = DEFAULT_UP_NEXT_ROWS.map((row) => ({ ...row, on: row.id !== "woke" }));
    const rules = { rows, leaveOut: [] };
    const awake = [seen(done("a", 50, woke)), done("b", 40)];
    expect(ids(list(awake, { ignoresRead: true, rules }))).toEqual(["b"]);
  });

  it("leaves threads out, and matches nothing with a rule it does not know", () => {
    const thread = done("a", 50);
    const title = { field: "title", operator: "is", values: ["a"] };
    const leaveOut: UpNextRules = { rows: null, leaveOut: [title] };
    expect(ids(list([thread], { rules: leaveOut }))).toEqual([]);
    const future = {
      id: "f",
      name: "f",
      on: true,
      rules: [title, { field: "mood", operator: "is", values: ["x"] }],
    };
    expect(ids(list([thread], { rules: { rows: [future], leaveOut: [] } }))).toEqual([]);
  });

  it("puts pinned threads before all others of their tab, unless that is off", () => {
    const pinnedAt = at(900);
    const threads = [
      approval("ask", 5),
      done("long", 90),
      done("pinned", 2, { pinnedAt }),
      done("pinned-longer", 3, { pinnedAt }),
      done("pinned-far", 50, { pinnedAt }),
      seen(done("pinned-quiet", 4, { pinnedAt })),
    ];
    const inOpenTab = (thread: UpNextThread) => thread.id !== "pinned-far";
    const order = ["pinned-longer", "pinned", "ask", "long", "pinned-far"];
    expect(ids(list(threads, { inOpenTab }))).toEqual(order);
    expect(ids(list(threads, { inOpenTab, tabs: "all" }))[0]).toBe("pinned-far");
    const unpinned = list(threads, { pinnedFirst: false });
    expect(ids(unpinned).slice(0, 2)).toEqual(["ask", "long"]);
  });

  it("accepts a notification outside the rules once, without reviving parked threads", () => {
    const target = seen(done("picked", 2));
    const threads = [
      approval("ask", 5),
      target,
      { ...target, environmentId: EnvironmentId.make("other") },
      done("settled", 5, { settledOverride: "settled" }),
      done("asleep", 5, { snoozedAt: at(1), snoozedUntil: "2026-12-27T13:00:00.000Z" }),
      done("archived", 5, { archivedAt: at(3) }),
    ];
    const rules: UpNextRules = {
      rows: null,
      leaveOut: [{ field: "title", operator: "is", values: ["picked"] }],
    };
    const queued = new Set(["picked", "asleep", "settled", "archived"].map(key));
    expect(ids(list(threads, { rules, queued }))).toEqual(["ask", "picked"]);
    expect(ids(list(threads, { rules }))).toEqual(["ask"]);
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
  type State = Parameters<typeof upNextMove>[1];
  const move = (
    reason: UpNextReason,
    open: State["open"],
    entries: State["entries"],
    { tabs = "first", isKnown = true }: Partial<Pick<State, "tabs" | "isKnown">> = {},
  ) => {
    const to = upNextMove(reason, { entries, tabs, open, routeKey: from, isKnown });
    return to.kind === "thread" ? to.key : to.kind === "stay" ? (to.stop?.kind ?? "stay") : to.kind;
  };

  // "tab" and "newThread stop" ask for a second press.
  it.each<[string, string, string]>([
    ["a press goes on", move(press(), quiet, listOf(a)), key("a")],
    ["one press leaves a request too", move(press(), asking, listOf(a)), key("a")],
    [
      "no press leaves a thread that still loads",
      move(press(true), null, listOf(a), { isKnown: false }),
      "stay",
    ],
    ["nor does a sent message", move(sent(), quiet, listOf(a), { isKnown: false }), "stay"],
    ["but settling it goes on", move(parked(), quiet, listOf(a), { isKnown: false }), key("a")],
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
    ["the open tab comes first", move(press(), quiet, listOf(elsewhere, a)), key("a")],
    ["a press leaves the tab", move(press(), quiet, listOf(elsewhere)), key("far")],
    ["or asks before it does", move(press(), quiet, listOf(elsewhere), { tabs: "one" }), "tab"],
    ...[
      ["Later", move(later("open"), asking, listOf(elsewhere), { tabs: "one" })],
      ["settling", move(parked(), quiet, listOf(elsewhere), { tabs: "one" })],
      ["a sent message", move(sent(), quiet, listOf(elsewhere), { tabs: "one" })],
      ["a new thread", move(press(), null, listOf(elsewhere), { tabs: "one" })],
    ].map(([what, actual]): [string, string, string] => [`${what} asks too`, actual!, "tab"]),
    [
      "and leaves with the second press",
      move(press(true), quiet, listOf(elsewhere), { tabs: "one" }),
      key("far"),
    ],
    ["the end asks first", move(press(), quiet, []), "newThread"],
    ["a new thread goes on", move(press(), null, listOf(a)), key("a")],
    ["a new thread at the end stays", move(press(true), null, []), "stay"],
  ])("%s", (_, actual, expected) => expect(actual).toBe(expected));

  it("opens a new thread with the second press at the end, also at a request", () => {
    const state = { entries: [], tabs: "first", routeKey: from, isKnown: true } as const;
    expect(upNextMove(press(), { ...state, open: asking }).kind).toBe("stay");
    expect(upNextMove(press(true), { ...state, open: asking }).kind).toBe("newThread");
  });

  it("picks a notification in another tab first but keeps the requested confirmation", () => {
    const entries = list([a.thread, elsewhere.thread], {
      queued: new Set([key("far")]),
      inOpenTab: (thread) => thread.id !== "far",
    });
    expect(move(press(), quiet, entries)).toEqual(key("far"));
    expect(move(press(), quiet, entries, { tabs: "one" })).toEqual("tab");
    expect(move(press(true), quiet, entries, { tabs: "one" })).toEqual(key("far"));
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

describe("followRound", () => {
  const now = (
    waiting: string[],
    openKey: string | null = null,
    isListed: (key: string) => boolean = () => true,
    rules = "",
  ) => ({ waiting, openKey, isListed, rules });
  const start = followRound(NEW_ROUND, now(["a", "b", "c"]));
  const inB = followRound(start, now(["a", "c"], "b"));

  it("keeps the place of the open thread, and of one that no longer waits", () => {
    expect(inB).toMatchObject({ order: ["a", "b", "c"], cursor: "b" });
    const inC = followRound(inB, now(["a"], "c"));
    expect(inC).toMatchObject({ order: ["a", "b", "c"], cursor: "c" });
  });

  it("puts a new thread below the one before it in the rules", () => {
    expect(followRound(inB, now(["a", "n", "c"], "b")).order).toEqual(["a", "n", "b", "c"]);
  });

  it("takes the open thread in at its place when it starts to wait, and keeps the round", () => {
    const quiet = followRound({ ...inB, cursor: "c" }, now(["x"], "y"));
    expect(quiet).toMatchObject({ order: ["x", "a", "b", "c"], cursor: "c" });
    expect(followRound(quiet, now(["x", "y"], "y"))).toMatchObject({
      order: ["x", "y", "a", "b", "c"],
      cursor: "y",
    });
  });

  describe("pins", () => {
    const pin = (
      from: typeof start,
      waiting: string[],
      openKey: string | null,
      pinned: string[],
      more: Partial<Parameters<typeof followRound>[1]> = {},
    ) => followRound(from, { ...now(waiting, openKey), pinned: new Set(pinned), ...more });

    it("stand above the others while they wait, whatever happened before", () => {
      const all = ["a", "b", "c"];
      const inB = pin(start, all, "b", ["b"]);
      expect(inB).toMatchObject({ order: ["b", "a", "c"], cursor: "b" });
      // A second pin joins the first one, and a drag cannot take one below the others.
      const both = pin(inB, all, "b", ["b", "c"]);
      expect(both.order).toEqual(["b", "c", "a"]);
      expect(pin(moveInRound(both, "b", "c"), all, "b", ["b", "c"]).order).toEqual(["c", "b", "a"]);
      expect(pin(moveInRound(both, "b", "a"), all, "b", ["b", "c"]).order).toEqual(["c", "b", "a"]);
      // A pin without news stays where it is, and an unpinned thread too.
      expect(pin(start, ["a", "b"], "a", ["c"]).order).toEqual(all);
    });

    it("keep the place of the user when no thread is open", () => {
      expect(pin(inB, ["a", "b", "c"], null, ["b"])).toMatchObject({
        order: ["b", "a", "c"],
        cursor: "a",
      });
      const inA = followRound(start, now(["a", "b", "c"], "a"));
      expect(pin(inA, ["a", "b", "c"], null, ["a"])).toMatchObject({
        order: ["a", "b", "c"],
        cursor: "a",
      });
    });

    it("keep the place of the user in their own tab", () => {
      const waiting = ["a", "far", "b", "c"];
      const groupOf = (key: string) => (key === "far" ? "far" : "");
      const round = { order: waiting, cursor: "b", rules: "" };
      const closed = pin(round, waiting, null, ["b"], { groupOf });
      expect(closed).toMatchObject({ order: ["b", "far", "a", "c"], cursor: "a" });
    });

    it("come first in their own tab, and after a pick", () => {
      const waiting = ["a", "far-ask", "far-done", "b"];
      const round = { order: waiting, cursor: "a", rules: "" };
      const groupOf = (key: string) => (key.startsWith("far") ? "far" : "");
      const tabs = pin(round, waiting, "a", ["far-done"], { groupOf });
      expect(tabs.order).toEqual(["a", "far-done", "far-ask", "b"]);
      expect(pin(tabs, waiting, "a", ["far-done"]).order).toEqual([
        "far-done",
        "a",
        "far-ask",
        "b",
      ]);
      const picks = new Set(["b"]);
      expect(pin(round, waiting, "a", ["far-done"], { picks }).order).toEqual([
        "far-done",
        "a",
        "b",
        "far-ask",
      ]);
    });
  });

  it("drops what no longer waits once the user goes back up, also with a click", () => {
    expect(followRound(inB, now(["c"], "a")).order).toEqual(["a", "c"]);
  });

  it("stays above the place of the open thread when that is settled or snoozed", () => {
    const isListed = (id: string) => id !== "b";
    const settled = followRound(inB, now(["a", "c"], null, isListed));
    expect(settled).toMatchObject({ order: ["a", "c"], cursor: "a" });
    expect(followRound(inB, now(["a", "c"], "b", isListed))).toEqual(settled);
  });

  it("makes a new order for other rules", () => {
    expect(
      followRound(
        inB,
        now(["c", "a"], null, () => true, "new"),
      ).order,
    ).toEqual(["c", "a"]);
  });

  it("goes down from the cursor and then back to the top", () => {
    const waiting = list([done("a", 9), done("b", 8), done("c", 7)]);
    const round = { order: ["a", "b", "c"].map(key), cursor: key("b"), rules: "" };
    expect(ids(belowCursor(round, waiting))).toEqual(["c", "a", "b"]);
    // The open thread is in another tab, so this one starts at its top.
    expect(ids(belowCursor(round, waiting, (id) => id !== key("b")))).toEqual(["a", "b", "c"]);
  });

  it("moves a thread by hand, up and down", () => {
    expect(moveInRound(start, "c", "a").order).toEqual(["c", "a", "b"]);
    expect(moveInRound(start, "a", "c").order).toEqual(["b", "c", "a"]);
    expect(moveInRound(start, "a", "gone")).toBe(start);
  });

  it("keeps the picks right below the open thread, in their order, whatever else changes", () => {
    const picks = new Set(["e", "b"]);
    const follow = (from: typeof NEW_ROUND, waiting: string[], openKey: string | null) =>
      followRound(from, { ...now(waiting, openKey), picks });
    const all = ["a", "b", "c", "d", "e"];
    const inC = follow({ order: all, cursor: "a", rules: "" }, all, "c");
    expect(inC).toMatchObject({ order: ["a", "c", "e", "b", "d"], cursor: "c" });
    // Going back up, a new request and other rules leave them first.
    const inA = follow(inC, all, "a");
    expect(inA.order).toEqual(["a", "e", "b", "c", "d"]);
    expect(follow(inA, ["a", "late", "b", "c", "d", "e"], "a").order.join()).toBe("a,e,b,late,c,d");
    expect(follow(NEW_ROUND, all, null).order).toEqual(["e", "b", "a", "c", "d"]);
    // The last open thread can be picked again after it left the window.
    expect(follow({ order: ["a", "b"], cursor: "b", rules: "" }, ["a", "b"], null)).toMatchObject({
      order: ["a", "b"],
      cursor: "a",
    });
  });

  it.each([
    ["an unrelated move", ["p", "q", "d", "c"], "d", ["p", "q"]],
    ["a card that no longer waits", ["p", "q", "c"], "d", ["p", "q"]],
    ["a thread above a pick", ["p", "c", "q", "d"], "c", ["p", "c", "q"]],
    ["a pick above another", ["q", "p", "c", "d"], "q", ["q", "p"]],
    ["the last pick at its place", ["p", "q", "c", "d"], "q", ["p", "q"]],
    ["a pick below the others", ["p", "c", "q", "d"], "q", ["p"]],
  ])("updates the picks after %s", (_, below, moved, picks) => {
    expect([...movePick(new Set(["p", "q"]), below, moved)]).toEqual(picks);
  });
});

describe("groupOutsideUpNext", () => {
  it("puts pinned and grouped threads that work in Working, and pinned ones first in each group", () => {
    const lineage = { parentThreadId: null, relationshipToParent: null };
    const thread = (id: string, more: object = {}) => done(id, 5, { lineage, ...more } as never);
    const busy = { runtime: { status: "running" } };
    const pin = { pinnedAt: at(60) };
    const waits = { blockedOnThreadWait: true };
    const groups = groupOutsideUpNext(
      [
        thread("quiet"),
        thread("pinned", { ...pin, group: { id: "other", name: "Other" } }),
        thread("beside pinned", { group: { id: "other", name: "Other" } }),
        thread("works", busy),
        thread("pinned works", { ...busy, ...pin }),
        thread("grouped works", { ...busy, group: { id: "group", name: "Group" } }),
        thread("waits", { ...busy, ...waits }),
        thread("pinned waits", { ...busy, ...pin, ...waits }),
        thread("pinned sleeps", { ...pin, snoozedUntil: at(-60), snoozedAt: at(1) }),
        thread("settled", { settledOverride: "settled" }),
      ] as never,
      NOW,
    );
    const names = Object.entries(groups).map(([group, threads]) => [
      group,
      threads.map(({ id }) => id as string),
    ]);
    expect(Object.fromEntries(names)).toEqual({
      quiet: ["pinned", expect.any(String), expect.any(String)],
      working: ["pinned works", expect.any(String), expect.any(String)],
      waiting: ["pinned waits", "waits"],
      snoozed: ["pinned sleeps"],
      settled: ["settled"],
    });
    expect(groups.working.map(({ id }) => id as string).toSorted()).toEqual([
      "grouped works",
      "pinned works",
      "works",
    ]);
  });
});
