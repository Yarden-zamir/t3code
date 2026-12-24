import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { IssueTrackerKind, type ThreadIssueLink } from "@t3tools/contracts/issue";
import { describe, expect, it } from "vite-plus/test";

import {
  linkedIssueOpenTarget,
  linkedIssueReadMode,
  linkedIssueWatchInput,
} from "./threadIssueList";

const link = {
  tracker: "gitlab",
  host: "gitlab.com",
  scope: "acme/app",
  key: "12",
  projectId: "project-1",
  url: "https://gitlab.com/acme/app/-/issues/12",
  source: "manual",
  linkedAt: "2026-12-01T00:00:00.000Z",
  displayKey: "#12",
  title: "Fix login",
} as unknown as ThreadIssueLink;

describe("linked issue rows", () => {
  it("reads live state only where the environment serves issues, GitLab by summary when offered", () => {
    expect(linkedIssueReadMode(undefined, link)).toBeNull();
    expect(linkedIssueReadMode({ issues: false, gitLabIssueSummaries: true }, link)).toBeNull();
    expect(linkedIssueReadMode({ issues: true, gitLabIssueSummaries: true }, link)).toBe("summary");
    expect(linkedIssueReadMode({ issues: true }, link)).toBe("detail");
    expect(
      linkedIssueReadMode(
        { issues: true, gitLabIssueSummaries: true },
        { tracker: IssueTrackerKind.make("jira") },
      ),
    ).toBe("detail");
  });

  it("opens the issue screen, or the tracker page where the environment serves no issues", () => {
    const environmentId = EnvironmentId.make("env-1");
    expect(linkedIssueOpenTarget(environmentId, link, true)).toEqual({
      kind: "issue",
      params: {
        environmentId: "env-1",
        projectId: "project-1",
        tracker: "gitlab",
        host: "gitlab.com",
        scope: "acme/app",
        issueKey: "12",
      },
    });
    expect(linkedIssueOpenTarget(environmentId, link, false)).toEqual({
      kind: "url",
      url: "https://gitlab.com/acme/app/-/issues/12",
    });
  });

  it("names the issue by its key fields in the watch command", () => {
    expect(linkedIssueWatchInput(ThreadId.make("thread-1"), link, false)).toEqual({
      threadId: "thread-1",
      tracker: "gitlab",
      host: "gitlab.com",
      scope: "acme/app",
      key: "12",
      watching: false,
    });
  });
});
