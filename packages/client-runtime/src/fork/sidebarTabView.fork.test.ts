import { EnvironmentId, ProjectId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { SidebarTab, SidebarTabs } from "@t3tools/contracts/sidebarTabs";
import { describe, expect, it } from "vite-plus/test";

import type { EnvironmentThreadShell } from "../state/models.ts";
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
  followOpenThread,
  type OpenSidebarTab,
  openTabShowsThread,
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

it("knows a drawing for each tab icon", () => {
  const drawing = (name: string) => groupIconSvg({ kind: "lucide", name, color: "gray" });
  for (const name of Object.values(SIDEBAR_TAB_ICONS)) {
    if (name !== null) expect(drawing(name), name).not.toBe(drawing("no-such-icon"));
  }
});
