import { EnvironmentId, ProjectId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { SidebarTab, SidebarTabs } from "@t3tools/contracts/sidebarTabs";
import { describe, expect, it } from "vite-plus/test";

import type { EnvironmentThreadShell } from "../state/models.ts";
import {
  filteredOlderSettledPageCap,
  wantedOlderSettledPages,
} from "../state/olderSettledThreads.ts";
import {
  compileSidebarTabs,
  DEFAULT_SIDEBAR_TAB_ID,
  deleteSidebarTab,
  resolveSidebarThreadTabId,
  sidebarTabShowsThread,
} from "../state/sidebarTabs.ts";
import { groupIconSvg } from "../threadGroupEditor.ts";
import { SIDEBAR_TAB_ICONS } from "./sidebarTabIcons.ts";
import {
  describeSidebarTabs,
  existingOpenTab,
  followOpenThread,
  type OpenSidebarTab,
  openTabShowsThread,
  pickSidebarTab,
  releaseHeldThread,
} from "./sidebarTabView.ts";
import { buildThreadRuleContext } from "./threadRules.ts";

const NOW = "2026-12-27T12:00:00.000Z";
const EARLIER = "2026-12-27T10:00:00.000Z";
const context = buildThreadRuleContext([], NOW);

/** A thread whose last run ended, and that the user opened after that. */
const thread = (id: string, more: Partial<EnvironmentThreadShell> = {}) =>
  ({
    environmentId: EnvironmentId.make("mac"),
    id: ThreadId.make(id),
    projectId: ProjectId.make("project"),
    title: id,
    providerInstanceId: "codex",
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    pendingSubagentRequest: null,
    runtime: null,
    latestRun: { runId: RunId.make(id), status: "completed", completedAt: EARLIER },
    lastVisitedAt: NOW,
    archivedAt: null,
    settledOverride: null,
    snoozedUntil: null,
    snoozedAt: null,
    source: { createdBy: "user", pendingRuntimeRequest: null },
    ...more,
  }) as unknown as EnvironmentThreadShell;
const unread = { lastVisitedAt: "2026-12-27T09:00:00.000Z" };

const news: SidebarTab = {
  id: "news",
  name: "News",
  rules: [{ field: "unread", operator: "is", values: ["yes"] }],
};
const work: SidebarTab = { id: "work", name: "Work", rules: [] };
const settings = (tabs: SidebarTab[], assignments = {}): SidebarTabs => ({
  tabs,
  assignments,
  defaultTab: {},
});

const open = (
  state: Partial<OpenSidebarTab>,
  tabs: SidebarTabs,
  shell: EnvironmentThreadShell | null,
) =>
  followOpenThread(
    { tabId: DEFAULT_SIDEBAR_TAB_ID, followed: null, held: null, ...state },
    {
      settings: tabs,
      compiled: compileSidebarTabs(tabs),
      context,
      threadKey: shell === null ? null : `mac:${shell.id}`,
      thread: shell,
    },
  );

describe("the open tab follows the open thread", () => {
  const tabs = settings([news, work], { "mac:a": "work" });

  it("goes to the tab of a thread that a link opened", () => {
    expect(open({}, tabs, thread("a")).tabId).toBe("work");
  });

  it("stays when the open tab shows the thread, or the user went to another tab meanwhile", () => {
    expect(open({ tabId: "work" }, tabs, thread("a")).tabId).toBe("work");
    const opened = open({}, tabs, thread("a"));
    const left = { ...opened, tabId: DEFAULT_SIDEBAR_TAB_ID };
    expect(open(left, tabs, thread("a")).tabId).toBe(DEFAULT_SIDEBAR_TAB_ID);
  });

  it("follows the same thread again after it was closed", () => {
    const closed = open({ ...open({}, tabs, thread("a")), tabId: "news" }, tabs, null);
    expect(open(closed, tabs, thread("a")).tabId).toBe("work");
  });

  it("keeps the row of a thread that the user just read, until it closes", () => {
    const opened = open({ tabId: "news" }, tabs, thread("b", unread));
    const read = open(opened, tabs, thread("b"));
    const compiled = compileSidebarTabs(tabs);
    expect(read.tabId).toBe("news");
    expect(openTabShowsThread(read, thread("b"), { compiled, context })).toBe(true);
    const closed = open(read, tabs, null);
    expect(openTabShowsThread(closed, thread("b"), { compiled, context })).toBe(false);
  });

  it("lives in no other tab while it keeps that row, but views show it", () => {
    const view: SidebarTab = {
      id: "view",
      name: "View of News",
      rules: [{ field: "tab", operator: "is", values: ["news"] }],
    };
    const withView = settings([news, view]);
    const tabsNow = { compiled: compileSidebarTabs(withView), context };
    const opened = open({ tabId: "news" }, withView, thread("b", unread));
    const { held } = open(opened, withView, thread("b"));
    const shownIn = (state: Pick<OpenSidebarTab, "held">) =>
      [DEFAULT_SIDEBAR_TAB_ID, "news", "view"].filter((tabId) =>
        openTabShowsThread({ tabId, held: state.held }, thread("b"), tabsNow),
      );
    expect(shownIn({ held })).toEqual(["news", "view"]);
    const picked = pickSidebarTab({ ...opened, held }, "view");
    expect(shownIn(picked)).toEqual([DEFAULT_SIDEBAR_TAB_ID]);
  });

  it("ends the hold when the user puts the thread into the tab of its rules", () => {
    const opened = open({ tabId: "news" }, tabs, thread("b", unread));
    const held = open(opened, tabs, thread("b"));
    const now = { compiled: compileSidebarTabs(tabs), context };
    const shownIn = (state: OpenSidebarTab) =>
      [DEFAULT_SIDEBAR_TAB_ID, "news"].filter((tabId) =>
        openTabShowsThread({ tabId, held: state.held }, thread("b"), now),
      );
    expect(shownIn(held)).toEqual(["news"]);
    expect(shownIn(releaseHeldThread(held, "mac:other"))).toEqual(["news"]);
    const released = releaseHeldThread(held, "mac:b");
    expect(shownIn(released)).toEqual([DEFAULT_SIDEBAR_TAB_ID]);
    // Nothing takes it back while the thread stays open.
    expect(shownIn(open(released, tabs, thread("b")))).toEqual([DEFAULT_SIDEBAR_TAB_ID]);
  });

  it("falls back to the first tab when another device deleted the open one, without a thread", () => {
    const state = { tabId: "news", followed: null, held: null };
    expect(existingOpenTab(state, compileSidebarTabs(tabs)).tabId).toBe("news");
    const less = compileSidebarTabs(deleteSidebarTab(tabs, "news"));
    const { tabId } = existingOpenTab(state, less);
    expect(tabId).toBe(DEFAULT_SIDEBAR_TAB_ID);
    expect(
      openTabShowsThread({ tabId, held: null }, thread("c"), { compiled: less, context }),
    ).toBe(true);
  });

  it("goes to the tab of the thread when another device deleted the open one", () => {
    const less = deleteSidebarTab(tabs, "news");
    expect(open({ tabId: "news" }, less, thread("a")).tabId).toBe("work");
  });
});

it("gives each tab its most urgent status and the count of the threads that want the user", () => {
  const tabs = settings([news, work], { "mac:ask": "work", "mac:busy": "work", "mac:old": "work" });
  const compiled = compileSidebarTabs(tabs);
  const threads = [
    thread("ask", { hasPendingUserInput: true }),
    thread("busy", { runtime: { status: "running" } } as never),
    thread("old", { ...unread, settledOverride: "settled" }),
    thread("new", unread),
    thread("read"),
  ];
  const described = describeSidebarTabs({
    threads,
    settings: tabs,
    compiled,
    now: NOW,
    showsThread: (tabId, shell) =>
      sidebarTabShowsThread({
        tabId,
        thread: shell,
        threadTabId: resolveSidebarThreadTabId(shell, compiled, context),
        compiled,
        context,
      }),
  });
  expect(
    described.map(({ name, status, waitingCount, openThreads }) => [
      name,
      status,
      waitingCount,
      openThreads.length,
    ]),
  ).toEqual([
    ["Threads", null, 0, 1],
    ["News", "done", 1, 1],
    ["Work", "input", 1, 2],
  ]);
});

it("reads one page of older threads for each step of a tab that shows few of them", () => {
  const mac = EnvironmentId.make("mac");
  const at = { settledAt: 1, threadId: ThreadId.make("old") };
  const pages = { status: "ready", frontier: at };
  const environments = new Map([[mac, { older: { count: 300 }, pages }]]) as never;
  const wanted = (loaded: number, visibleCount: number) =>
    wantedOlderSettledPages({
      requested: new Map([[mac, loaded]]),
      environments,
      listedCount: 0,
      visibleCount,
      maxPagesPerEnvironment: filteredOlderSettledPageCap(visibleCount),
    }).get(mac);
  expect([wanted(0, 10), wanted(1, 10), wanted(1, 35), wanted(2, 35)]).toEqual([1, 1, 2, 2]);
});

it("knows a drawing for each tab icon", () => {
  const drawing = (name: string) => groupIconSvg({ kind: "lucide", name, color: "gray" });
  for (const name of Object.values(SIDEBAR_TAB_ICONS)) {
    if (name !== null) expect(drawing(name), name).not.toBe(drawing("no-such-icon"));
  }
});
