import {
  DEFAULT_BROWSER_EXTENSION_TEMPLATES,
  type BrowserExtensionThreadCard,
} from "@t3tools/contracts/forkExtension";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";

import { parseGitHubPageFromUrl } from "../sites/github";
import { parseJiraPageFromUrl } from "../sites/jira";
import { summarizeListBadge } from "./status";
import { buildNewThreadUrl, buildOpenThreadUrl, renderPromptTemplate } from "./templates";
import { adaptThemeCssForShadowRoot } from "./theme";

function sampleCard(
  overrides: Partial<BrowserExtensionThreadCard> = {},
): BrowserExtensionThreadCard {
  return {
    id: ThreadId.make("t-1"),
    environmentId: EnvironmentId.make("env-1"),
    environmentLabel: "Mac",
    environmentMachine: "laptop",
    projectId: ProjectId.make("p-1"),
    projectTitle: "Yarden-zamir/t3code",
    projectIcon: null,
    projectFaviconDataUrl: null,
    title: "PR Links Extension",
    branch: "feat/extension",
    hasWorktree: true,
    createdAt: "2026-12-04T12:00:00.000Z",
    updatedAt: "2026-12-04T14:00:00.000Z",
    activityAt: "2026-12-04T14:00:00.000Z",
    archived: false,
    settled: false,
    pinned: false,
    unread: false,
    woke: false,
    status: "ready",
    statusStartedAt: null,
    goal: null,
    subagent: false,
    lineage: null,
    modelLabel: "claude-opus-5-5",
    runtimeMode: "full-access",
    plan: null,
    backgroundTaskCount: null,
    subagentCount: null,
    messageCount: 5,
    lastError: null,
    limitResetAt: null,
    providerIds: [],
    pullRequests: [],
    issues: [],
    matchReason: "pr-link",
    relevanceScore: 1080,
    linkedWatchTarget: null,
    ...overrides,
  };
}

describe("browser extension helpers", () => {
  it("renders prompt templates and builds desktop and web deep links", () => {
    const prompt = renderPromptTemplate(DEFAULT_BROWSER_EXTENSION_TEMPLATES.prComment, {
      author: "alice",
      url: "https://github.com/Yarden-zamir/t3code/pull/777#discussion_r1",
      body: "Please handle empty scopes.",
    });
    expect(prompt).toBe(
      "Address this review comment by @alice on https://github.com/Yarden-zamir/t3code/pull/777#discussion_r1:\n\n> Please handle empty scopes.",
    );

    expect(
      buildOpenThreadUrl({
        environmentId: "env-1",
        threadId: "t-1",
        openTarget: "desktop",
        endpointUrl: "http://127.0.0.1:3773",
      }),
    ).toBe("t3-thread://v2/env-1/t-1");

    expect(
      buildOpenThreadUrl({
        environmentId: "env-1",
        threadId: "t-1",
        openTarget: "desktop",
        endpointUrl: "http://127.0.0.1:3773",
        prompt: "Check CI",
      }),
    ).toBe("t3code://threads/env-1/t-1?prompt=Check+CI");

    expect(
      buildOpenThreadUrl({
        environmentId: "env-1",
        threadId: "t-1",
        openTarget: "web",
        endpointUrl: "https://t3.example.com/prefix/",
        prompt: "Review this",
      }),
    ).toBe("https://t3.example.com/prefix/env-1/t-1?prompt=Review+this");

    expect(
      buildNewThreadUrl({
        prompt: "Investigate",
        openTarget: "web",
        endpointUrl: "https://t3.example.com/prefix",
        pr: "org/repo#42",
      }),
    ).toBe("https://t3.example.com/prefix/new?pr=org%2Frepo%2342&prompt=Investigate");

    expect(
      buildNewThreadUrl({
        prompt: "Fix check",
        openTarget: "web",
        endpointUrl: "http://127.0.0.1:3773",
        pr: "yarden-zamir/t3code#777",
      }),
    ).toBe("http://127.0.0.1:3773/new?pr=yarden-zamir%2Ft3code%23777&prompt=Fix+check");
  });

  it("summarizes list badges by highest live status priority", () => {
    const badge = summarizeListBadge([
      sampleCard({ id: ThreadId.make("t-idle"), status: "ready" }),
      sampleCard({ id: ThreadId.make("t-work"), status: "working" }),
      sampleCard({ id: ThreadId.make("t-app"), status: "approval" }),
    ]);
    expect(badge).toEqual({
      label: "Approval",
      tone: "warning",
      icon: "approval",
      count: 3,
      activePulse: false,
    });

    const watchingBadge = summarizeListBadge([
      sampleCard({
        linkedWatchTarget: {
          kind: "pull-request",
          host: "github.com",
          repository: "Yarden-zamir/t3code",
          number: 777,
          watching: true,
          ended: false,
        },
      }),
    ]);
    expect(watchingBadge?.label).toBe("Watching");
    expect(watchingBadge?.icon).toBe("watching");
  });

  it("strips remote fetches and adapts :root/html theme CSS for Shadow DOM", () => {
    const css = adaptThemeCssForShadowRoot(`
      @import url("https://evil.example/leak.css");
      html[data-theme-id="tick3d"] [data-testid="sidebar-row-card"] {
        background: #fde047;
        background-image: url("https://evil.example/track.png");
        border: 2px solid #000;
      }
      :root { --radius: 6px; }
    `);
    expect(css).not.toContain("evil.example");
    expect(css).not.toContain("@import");
    expect(css).toContain('[data-t3-theme-root][data-theme-id="tick3d"]');
    expect(css).toContain("[data-t3-theme-root] { --radius: 6px; }");
    expect(css).toContain("background: #fde047;");
  });

  it("parses GitHub PR, Issue, Branch, and Jira browse/board URLs", () => {
    const pr = parseGitHubPageFromUrl(new URL("https://github.com/Yarden-zamir/t3code/pull/762"));
    expect(pr?.query).toMatchObject({
      kind: "github-pr",
      repository: "yarden-zamir/t3code",
      number: 762,
    });

    const issue = parseGitHubPageFromUrl(
      new URL("https://github.com/Yarden-zamir/t3code/issues/709"),
    );
    expect(issue?.query).toMatchObject({
      kind: "github-issue",
      repository: "yarden-zamir/t3code",
      number: 709,
    });

    const jiraBrowse = parseJiraPageFromUrl(
      new URL("https://qlik-dev.atlassian.net/browse/QCDI-10769"),
      [],
    );
    expect(jiraBrowse?.query).toMatchObject({
      kind: "jira-issue",
      host: "qlik-dev.atlassian.net",
      key: "QCDI-10769",
      projectKey: "QCDI",
    });

    const jiraBoard = parseJiraPageFromUrl(
      new URL("https://jira.internal.corp/jira/software/boards/42?selectedIssue=QCDI-999"),
      ["jira.internal.corp"],
    );
    expect(jiraBoard?.query).toMatchObject({
      kind: "jira-issue",
      host: "jira.internal.corp",
      key: "QCDI-999",
    });
  });
});
