import { EnvironmentId, ProjectId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { SidebarTab, SidebarTabs } from "@t3tools/contracts/sidebarTabs";
import { describe, expect, it } from "vite-plus/test";

import { makeThreadFixture } from "../../test-fixtures";
import {
  compileSidebarTabs,
  DEFAULT_SIDEBAR_TAB_ID,
  fitSidebarTabItems,
  type HeldThread,
  holdOpenThread,
  moveSidebarThreads,
  pruneSidebarTabAssignments,
  resolveSidebarThreadTabId,
  sidebarTabShowsThread,
  sidebarTabThreadKey,
  withLocalVisit,
} from "./sidebarTabs.logic";
import { isSidebarThreadUnread } from "../Sidebar.logic";
import {
  buildThreadRuleContext,
  threadRuleMatches,
  toggleThreadRuleValue,
} from "@t3tools/client-runtime/fork/threadRules";

const mac = EnvironmentId.make("environment-mac");
const vps = EnvironmentId.make("environment-vps");

// The same repository is a different project on each machine.
const context = buildThreadRuleContext(
  [
    {
      environmentId: mac,
      id: "project-mac",
      repositoryIdentity: {
        canonicalKey: "github.com/yarden-zamir/t3code",
        locator: { source: "git-remote", remoteName: "origin", remoteUrl: "https://x" },
      },
    },
    {
      environmentId: vps,
      id: "project-vps",
      repositoryIdentity: {
        canonicalKey: "github.com/yarden-zamir/t3code",
        locator: { source: "git-remote", remoteName: "origin", remoteUrl: "https://x" },
      },
    },
  ],
  "2026-12-27T12:00:00.000Z",
);

const thread = (environmentId: EnvironmentId, title: string, projectId = "project-mac") =>
  makeThreadFixture({
    environmentId,
    id: ThreadId.make(title),
    projectId: ProjectId.make(projectId),
    title,
  });

const conductor = thread(mac, "Conductor");
const other = thread(mac, "Fix overlay");
const monitors: SidebarTab = {
  id: "monitors",
  name: "Monitors",
  rules: [{ field: "title", operator: "is", values: ["conductor"] }],
};
const all: SidebarTab = {
  id: "all",
  name: "All",
  rules: [{ field: "tab", operator: "is_not", values: [] }],
};
const settings = (
  tabs: SidebarTab[],
  assignments: SidebarTabs["assignments"] = {},
): SidebarTabs => ({ tabs, assignments, defaultTab: {} });
const tabOf = (subject: typeof conductor, value: SidebarTabs) =>
  resolveSidebarThreadTabId(subject, compileSidebarTabs(value), context);

describe("sidebar tab resolution", () => {
  it("prefers a drag assignment, then the first matching tab, then the default tab", () => {
    const value = settings([monitors], { [sidebarTabThreadKey(other)]: "monitors" });
    expect(tabOf(other, value)).toBe("monitors");
    expect(tabOf(conductor, settings([monitors]))).toBe("monitors");
    expect(tabOf(other, settings([monitors]))).toBe(DEFAULT_SIDEBAR_TAB_ID);
  });

  it("matches a repository rule on every machine, not by project id", () => {
    const repo: SidebarTab = {
      id: "repo",
      name: "t3code",
      rules: [{ field: "project", operator: "is", values: ["github.com/yarden-zamir/t3code"] }],
    };
    expect(tabOf(thread(vps, "On the VPS", "project-vps"), settings([repo]))).toBe("repo");
  });

  it("skips a rule from a newer version instead of letting it claim every thread", () => {
    const future: SidebarTab = {
      id: "future",
      name: "Future",
      rules: [{ field: "label", operator: "has", values: ["x"] }],
    };
    expect(tabOf(other, settings([future]))).toBe(DEFAULT_SIDEBAR_TAB_ID);
  });

  // A finished thread reads as Done and Ready at once, so a tab rule on Ready from before Done
  // existed keeps its threads.
  it("matches Done beside Ready, and Unread until the visit", () => {
    const finished = {
      ...other,
      latestRun: {
        runId: RunId.make("run-1"),
        status: "completed" as const,
        requestedAt: null,
        startedAt: null,
        completedAt: "2026-12-27T11:00:00.000Z",
        assistantMessageId: null,
      },
      lastVisitedAt: "2026-12-27T10:00:00.000Z",
    };
    const seen = { ...finished, lastVisitedAt: "2026-12-27T11:30:00.000Z" };
    const matches = (subject: typeof other, field: "status" | "unread", value: string) =>
      threadRuleMatches({ field, operator: "is", values: [value] }, subject, context, "default");
    expect([finished, seen].map((subject) => matches(subject, "status", "ready"))).toEqual([
      true,
      true,
    ]);
    expect([finished, seen].map((subject) => matches(subject, "status", "done"))).toEqual([
      true,
      false,
    ]);
    expect([finished, seen].map((subject) => matches(subject, "unread", "yes"))).toEqual([
      true,
      false,
    ]);
  });

  it("reads unread like the row and the next unread command, also for a terminal", () => {
    const terminal = (kind: "bell" | "exit", exitCode: number) => ({
      ...other,
      lastVisitedAt: "2026-12-27T10:00:00.000Z",
      terminal: {
        status: "running" as const,
        running: false,
        failedAt: null,
        attention: { kind, at: "2026-12-27T11:00:00.000Z", exitCode },
      } as unknown as NonNullable<typeof other.terminal>,
    });
    const rule = { field: "unread", operator: "is", values: ["yes"] } as const;
    for (const thread of [terminal("bell", 0), terminal("exit", 1), terminal("exit", 0)]) {
      expect(threadRuleMatches(rule, thread, context, "default")).toBe(true);
      expect(isSidebarThreadUnread(thread)).toBe(true);
    }
  });

  it("matches the visit of this client on a server that keeps none", () => {
    const { lastVisitedAt: _, ...rest } = {
      ...other,
      snoozedAt: "2026-12-27T09:00:00.000Z",
      snoozedUntil: "2026-12-27T10:00:00.000Z",
    };
    const woke = (localVisit: string) =>
      threadRuleMatches(
        { field: "woke", operator: "is", values: ["yes"] },
        withLocalVisit<typeof other>(rest, localVisit),
        context,
        "default",
      );
    expect([woke("2026-12-27T09:30:00.000Z"), woke("2026-12-27T11:00:00.000Z")]).toEqual([
      true,
      false,
    ]);
  });

  it("shows every thread in an any-tab view, which holds none itself", () => {
    const value = settings([monitors, all]);
    const shows = (subject: typeof conductor) =>
      sidebarTabShowsThread({
        tabId: "all",
        thread: subject,
        threadTabId: tabOf(subject, value),
        compiled: compileSidebarTabs(value),
        context,
      });
    expect([shows(conductor), shows(other)]).toEqual([true, true]);
    expect(tabOf(other, value)).toBe(DEFAULT_SIDEBAR_TAB_ID);
  });
});

describe("holdOpenThread", () => {
  const unread = { threadKey: "b", tabId: "unread", settingsKey: "1" };
  const seen = { ...unread, threadTabId: "default", shown: false };
  const opened = holdOpenThread(null, { ...unread, threadTabId: "unread", shown: true });

  it("keeps the row while the thread is open, and ends with the thread, the tab or an edit", () => {
    expect(opened).toMatchObject({ shows: true, isHome: true });
    expect(holdOpenThread(opened, seen)).toBe(opened);
    expect(holdOpenThread(opened, { ...seen, threadKey: "c" })?.shows).toBe(false);
    expect(holdOpenThread(opened, { ...seen, settingsKey: "2" })?.shows).toBe(false);
    const away = holdOpenThread(opened, { ...seen, tabId: "other" });
    expect(away?.shows).toBe(false);
    expect(holdOpenThread(away, seen)?.shows).toBe(false);
  });

  it("keeps a thread that joins the selected tab while it is open", () => {
    const asked = holdOpenThread(holdOpenThread(null, seen), { ...seen, shown: true });
    expect(holdOpenThread(asked, seen)).toMatchObject({ shows: true, isHome: false });
  });

  it("shows a linked thread in its tab when the visit lands before the switch", () => {
    const linked: HeldThread | null = holdOpenThread(null, {
      ...unread,
      tabId: "default",
      threadTabId: "unread",
      shown: false,
    });
    expect(holdOpenThread(linked, seen)).toMatchObject({ shows: true, isHome: true });
  });
});

describe("sidebar tab assignments", () => {
  it("writes an entry only where the rules give another tab", () => {
    const value = settings([monitors]);
    // Already in its tab: no change.
    expect(moveSidebarThreads(value, [conductor], "monitors", context)).toEqual(value);
    // No rule claims it: a drop on the default tab writes nothing.
    expect(moveSidebarThreads(value, [other], DEFAULT_SIDEBAR_TAB_ID, context)).toEqual(value);
    // A rule claims it: the default entry keeps it out.
    expect(
      moveSidebarThreads(value, [conductor], DEFAULT_SIDEBAR_TAB_ID, context).assignments,
    ).toEqual({ [sidebarTabThreadKey(conductor)]: DEFAULT_SIDEBAR_TAB_ID });
  });

  it("prunes entries of a tab that cannot hold threads only", () => {
    const value = settings([monitors, all], {
      [sidebarTabThreadKey(other)]: "monitors",
      // Shells leave out older settled threads: a thread the client does not hold keeps its drag.
      "environment-mac:older-settled-thread": "monitors",
      [sidebarTabThreadKey(conductor)]: "monitors",
      "environment-mac:in-a-view": "all",
    });
    // The rules put Conductor in Monitors now, but a title or status can change: the drag holds.
    expect(pruneSidebarTabAssignments(value).assignments).toEqual({
      [sidebarTabThreadKey(other)]: "monitors",
      "environment-mac:older-settled-thread": "monitors",
      [sidebarTabThreadKey(conductor)]: "monitors",
    });
  });
});

describe("fitSidebarTabItems", () => {
  it("shows whole tabs only, keeps the selected tab, and leaves room for the more menu", () => {
    const widths = [70, 60, 80, 90];
    expect(
      fitSidebarTabItems({ widths, available: 400, gap: 4, moreWidth: 40, selectedIndex: 0 }),
    ).toEqual([0, 1, 2, 3]);
    // 200 px: the menu takes 44 px, so tabs 0 and 1 fit in 156 px.
    expect(
      fitSidebarTabItems({ widths, available: 200, gap: 4, moreWidth: 40, selectedIndex: 1 }),
    ).toEqual([0, 1]);
    // The selected last tab replaces the tabs that would push it out.
    expect(
      fitSidebarTabItems({ widths, available: 200, gap: 4, moreWidth: 40, selectedIndex: 3 }),
    ).toEqual([3]);
  });
});

describe("toggleThreadRuleValue", () => {
  it("keeps a view a view when its last tab is unchecked, and drops other empty rules", () => {
    const view: SidebarTab["rules"] = [{ field: "tab", operator: "is", values: ["monitors"] }];
    expect(toggleThreadRuleValue(view, "tab", "monitors", false)).toEqual([
      { field: "tab", operator: "is_not", values: [] },
    ]);
    const status: SidebarTab["rules"] = [{ field: "status", operator: "is", values: ["input"] }];
    expect(toggleThreadRuleValue(status, "status", "input", false)).toEqual([]);
  });
});
