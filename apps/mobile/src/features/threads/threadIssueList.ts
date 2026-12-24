import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ServerConfig } from "@t3tools/contracts/server";
import type { ThreadIssueLink } from "@t3tools/contracts/issue";

import type { IssueParams } from "../issues/issueParams";

type IssueCapabilities = Pick<
  ServerConfig["environment"]["capabilities"],
  "issues" | "gitLabIssueSummaries"
>;

/** How a linked issue's live state is read: not at all, GitLab's lighter summary, or the detail. */
export function linkedIssueReadMode(
  capabilities: IssueCapabilities | undefined,
  link: Pick<ThreadIssueLink, "tracker">,
): "summary" | "detail" | null {
  if (capabilities?.issues !== true) return null;
  return capabilities.gitLabIssueSummaries === true && link.tracker === "gitlab"
    ? "summary"
    : "detail";
}

/** The issue screen when the environment serves issues, the tracker's page otherwise. */
export function linkedIssueOpenTarget(
  environmentId: EnvironmentId,
  link: ThreadIssueLink,
  issuesEnabled: boolean,
):
  | { readonly kind: "issue"; readonly params: IssueParams }
  | { readonly kind: "url"; readonly url: string } {
  if (!issuesEnabled) return { kind: "url", url: link.url };
  return {
    kind: "issue",
    params: {
      environmentId: String(environmentId),
      projectId: String(link.projectId),
      tracker: link.tracker,
      host: link.host,
      scope: link.scope,
      issueKey: link.key,
    },
  };
}

export function linkedIssueWatchInput(
  threadId: ThreadId,
  link: ThreadIssueLink,
  watching: boolean,
) {
  return {
    threadId,
    tracker: link.tracker,
    host: link.host,
    scope: link.scope,
    key: link.key,
    watching,
  };
}
