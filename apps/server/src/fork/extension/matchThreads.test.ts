import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { IssueTrackerKind } from "@t3tools/contracts/issue";
import type { OrchestrationProjectShell } from "@t3tools/contracts/orchestrationProject";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import {
  listRecentThreadCards,
  type MatchProjectContext,
  matchThreadsForQuery,
} from "./matchThreads.ts";

const NOW_MS = Date.parse("2026-12-04T15:00:00.000Z");
const ENV = {
  environmentId: EnvironmentId.make("env-mac"),
  label: "Mac",
  machine: "laptop" as const,
};
const PROJECT_ID = ProjectId.make("proj-1");

function makeProjectCtx(): Map<ProjectId, MatchProjectContext> {
  const project = {
    id: PROJECT_ID,
    title: "Yarden-zamir/t3code",
    workspaceRoot: "/tmp/t3code",
    createdAt: DateTime.makeUnsafe(NOW_MS - 86_400_000),
    updatedAt: DateTime.makeUnsafe(NOW_MS - 3_600_000),
  } as unknown as OrchestrationProjectShell;
  return new Map([
    [
      PROJECT_ID,
      {
        project,
        repositoryIdentity: {
          canonicalKey: "github.com/yarden-zamir/t3code",
          locator: {
            source: "git-remote",
            remoteName: "origin" as never,
            remoteUrl: "https://github.com/Yarden-zamir/t3code.git",
          },
          owner: "Yarden-zamir",
          name: "t3code",
        },
        faviconDataUrl: null,
      },
    ],
  ]);
}

function makeThread(
  id: string,
  overrides: Partial<OrchestrationV2ThreadShell> = {},
): OrchestrationV2ThreadShell {
  return {
    id: ThreadId.make(id),
    projectId: PROJECT_ID,
    title: `Thread ${id}`,
    branch: null,
    worktreePath: null,
    providerInstanceId: ProviderInstanceId.make("claudeAgent"),
    modelSelection: {
      provider: ProviderDriverKind.make("claudeAgent"),
      instanceId: ProviderInstanceId.make("claudeAgent"),
      model: "claude-opus-5-5",
    },
    runtimeMode: "full-access",
    interactionMode: "default",
    activeProviderThreadId: null,
    providerInstanceHistory: [],
    lineage: {
      parentThreadId: null,
      relationshipToParent: null,
      rootThreadId: ThreadId.make(id),
    },
    status: "idle",
    activeRunId: null,
    latestRunId: null,
    pendingRuntimeRequest: null,
    pendingBackgroundTasks: [],
    hasActionableProposedPlan: false,
    goal: null,
    latestVisibleMessage: null,
    latestUserMessageAt: null,
    itemCount: 4,
    visibleItemCount: 4,
    settledOverride: null,
    settledAt: null,
    createdAt: DateTime.makeUnsafe(NOW_MS - 7_200_000),
    updatedAt: DateTime.makeUnsafe(NOW_MS - 600_000),
    archivedAt: null,
    deletedAt: null,
    createdBy: "user",
    creationSource: "web",
    ...overrides,
  } as unknown as OrchestrationV2ThreadShell;
}

describe("matchThreadsForQuery", () => {
  it("ranks direct PR links ahead of Jira cross-links and branch matches, and excludes stack-dismissed links", () => {
    const projects = makeProjectCtx();
    const directPr = makeThread("t-direct", {
      title: "Fix browser extension",
      updatedAt: DateTime.makeUnsafe(NOW_MS - 3_600_000),
      pullRequests: [
        {
          host: "github.com",
          repository: "Yarden-zamir/t3code",
          number: 777,
          url: "https://github.com/Yarden-zamir/t3code/pull/777",
          source: "agent",
          linkedAt: "2026-12-04T14:00:00.000Z",
          snapshot: {
            state: "open",
            title: "QCDI-10769 build extension",
            headBranch: "feat/extension",
            baseBranch: "main",
            isDraft: false,
            updatedAt: "2026-12-04T14:00:00.000Z",
            syncedAt: "2026-12-04T14:00:00.000Z",
          },
          stack: null,
        },
      ],
    });
    const crossJira = makeThread("t-jira-cross", {
      title: "Ticket discussion",
      updatedAt: DateTime.makeUnsafe(NOW_MS - 60_000),
      issues: [
        {
          tracker: IssueTrackerKind.make("jira"),
          host: "atlassian.net",
          scope: "QCDI",
          key: "QCDI-10769",
          projectId: PROJECT_ID,
          url: "https://qlik-dev.atlassian.net/browse/QCDI-10769",
          source: "agent",
          linkedAt: "2026-12-04T14:00:00.000Z",
          displayKey: "QCDI-10769",
          title: "Extension ticket",
        },
      ],
    });
    const branchMatch = makeThread("t-branch", {
      title: "Branch checkout",
      branch: "feat/extension" as never,
      updatedAt: DateTime.makeUnsafe(NOW_MS - 30_000),
    });
    const dismissed = makeThread("t-dismissed", {
      pullRequests: [
        {
          host: "github.com",
          repository: "Yarden-zamir/t3code",
          number: 777,
          url: "https://github.com/Yarden-zamir/t3code/pull/777",
          source: "stack-dismissed",
          linkedAt: "2026-12-04T14:00:00.000Z",
          snapshot: null,
          stack: null,
        },
      ],
    });

    const matched = matchThreadsForQuery({
      query: {
        kind: "github-pr",
        repository: "Yarden-zamir/t3code",
        number: 777,
        headBranch: "feat/extension",
        title: "QCDI-10769 build extension",
      },
      threads: [branchMatch, crossJira, dismissed, directPr],
      projects,
      environment: ENV,
      includeArchived: true,
      includeSubagents: false,
      limit: 20,
      nowMs: NOW_MS,
    });

    expect(matched.map((card) => card.id)).toEqual(["t-direct", "t-jira-cross", "t-branch"]);
    expect(matched[0]?.matchReason).toBe("pr-link");
    expect(matched[0]?.linkedWatchTarget).toEqual({
      kind: "pull-request",
      host: "github.com",
      repository: "Yarden-zamir/t3code",
      number: 777,
      watching: false,
      ended: false,
    });
    expect(matched[1]?.matchReason).toBe("cross-link");
    expect(matched[1]?.linkedWatchTarget).toBeNull();
    expect(matched[2]?.matchReason).toBe("branch");
  });

  it("reports card times from the thread's real timestamps", () => {
    const thread = makeThread("t-times", {
      createdAt: DateTime.makeUnsafe(NOW_MS - 7_200_000),
      updatedAt: DateTime.makeUnsafe(NOW_MS - 600_000),
    });

    const [card] = listRecentThreadCards({
      threads: [thread],
      projects: makeProjectCtx(),
      environment: ENV,
      search: "",
      includeArchived: true,
      includeSubagents: true,
      limit: 5,
      nowMs: NOW_MS,
    });

    expect(card?.createdAt).toBe("2026-12-04T13:00:00.000Z");
    expect(card?.activityAt).toBe("2026-12-04T14:50:00.000Z");
  });

  it("hides subagents and delegated threads by default and ranks parents ahead when included", () => {
    const projects = makeProjectCtx();
    const issueLink = {
      tracker: IssueTrackerKind.make("jira"),
      host: "atlassian.net",
      scope: "QCDI",
      key: "QCDI-10769",
      projectId: PROJECT_ID,
      url: "https://qlik-dev.atlassian.net/browse/QCDI-10769",
      source: "agent" as const,
      linkedAt: "2026-12-04T14:00:00.000Z",
      displayKey: "QCDI-10769",
      title: "Processed changes counter",
    };

    const parent = makeThread("t-parent", {
      issues: [issueLink],
      updatedAt: DateTime.makeUnsafe(NOW_MS - 3_600_000),
    });
    const subagent = makeThread("t-sub", {
      issues: [issueLink],
      lineage: {
        parentThreadId: ThreadId.make("t-parent"),
        relationshipToParent: "subagent",
        rootThreadId: ThreadId.make("t-parent"),
      },
      updatedAt: DateTime.makeUnsafe(NOW_MS - 10_000),
    });
    const delegated = makeThread("t-delegated", {
      issues: [issueLink],
      delegatedFrom: {
        environmentId: ENV.environmentId,
        threadId: ThreadId.make("t-parent"),
        title: "Parent",
      },
      updatedAt: DateTime.makeUnsafe(NOW_MS - 5_000),
    });

    const hidden = matchThreadsForQuery({
      query: { kind: "jira-issue", host: "qlik-dev.atlassian.net", key: "QCDI-10769" },
      threads: [subagent, delegated, parent],
      projects,
      environment: ENV,
      includeArchived: true,
      includeSubagents: false,
      limit: 20,
      nowMs: NOW_MS,
    });
    expect(hidden.map((card) => card.id)).toEqual(["t-parent"]);
    expect(hidden[0]?.linkedWatchTarget).toEqual({
      kind: "issue",
      tracker: IssueTrackerKind.make("jira"),
      host: "atlassian.net",
      scope: "QCDI",
      key: "QCDI-10769",
      watching: false,
    });

    const shown = matchThreadsForQuery({
      query: { kind: "jira-issue", host: "qlik-dev.atlassian.net", key: "QCDI-10769" },
      threads: [subagent, delegated, parent],
      projects,
      environment: ENV,
      includeArchived: true,
      includeSubagents: true,
      limit: 20,
      nowMs: NOW_MS,
    });
    expect(shown[0]?.id).toBe("t-parent");
    expect(shown).toHaveLength(3);
  });

  it("prioritizes live attention threads and filters recent thread search cleanly", () => {
    const projects = makeProjectCtx();
    const idle = makeThread("t-idle", {
      title: "Old idle work",
      updatedAt: DateTime.makeUnsafe(NOW_MS - 60_000),
    });
    const working = makeThread("t-working", {
      title: "Active working thread",
      status: "running",
      activityRunStatus: "running",
      activityRunStartedAt: DateTime.makeUnsafe(NOW_MS - 120_000),
      updatedAt: DateTime.makeUnsafe(NOW_MS - 120_000),
    });
    const approval = makeThread("t-approval", {
      title: "Waiting for approval",
      pendingRuntimeRequest: {
        id: "req-1",
        kind: "command_approval",
        createdAt: DateTime.makeUnsafe(NOW_MS - 300_000),
      } as never,
      updatedAt: DateTime.makeUnsafe(NOW_MS - 300_000),
    });

    const recent = listRecentThreadCards({
      search: "",
      threads: [idle, working, approval],
      projects,
      environment: ENV,
      includeArchived: false,
      includeSubagents: false,
      limit: 10,
      nowMs: NOW_MS,
    });

    expect(recent.map((c) => c.id)).toEqual(["t-approval", "t-working", "t-idle"]);
    expect(recent[0]?.status).toBe("approval");
    expect(recent[1]?.status).toBe("working");
    expect(recent[2]?.status).toBe("ready");
  });
});
