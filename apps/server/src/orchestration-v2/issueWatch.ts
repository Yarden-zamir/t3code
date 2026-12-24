import type {
  IssueChild,
  IssueComment,
  IssueDetail,
  ThreadIssueLink,
  ThreadIssueWatch,
  IssueWatchSeen,
} from "@t3tools/contracts/issue";
import type {
  OrchestrationV2Notification,
  OrchestrationV2ThreadShell,
} from "@t3tools/contracts/orchestrationV2";

/** Every issue wake ID starts with this, so the orchestrator can hold a new wake behind a queued one. */
export const ISSUE_WATCH_MESSAGE_PREFIX = "message:issue-watch:";
const LISTED_ITEMS = 10;
const SNIPPET_LENGTH = 200;

/** A paused watch keeps its state and is not read until its thread is active again. */
export function issueWatchPaused(
  thread: Pick<
    OrchestrationV2ThreadShell,
    "archivedAt" | "settledOverride" | "settledAt" | "handoff" | "lineage"
  >,
): boolean {
  return (
    thread.archivedAt !== null ||
    thread.settledOverride === "settled" ||
    thread.settledAt !== null ||
    thread.handoff?.state === "departing" ||
    thread.handoff?.state === "departed" ||
    thread.lineage.relationshipToParent === "subagent"
  );
}

export type IssueWatchChange =
  | { readonly kind: "status"; readonly from: string; readonly to: string }
  | { readonly kind: "closed"; readonly state: string }
  | { readonly kind: "reopened"; readonly state: string }
  | {
      readonly kind: "assignees";
      readonly added: ReadonlyArray<string>;
      readonly removed: ReadonlyArray<string>;
    }
  | { readonly kind: "comments"; readonly comments: ReadonlyArray<IssueComment> }
  | { readonly kind: "children"; readonly added: ReadonlyArray<IssueChild> };

export interface IssueWatchReport {
  readonly changes: ReadonlyArray<IssueWatchChange>;
  readonly seen: IssueWatchSeen;
  /** The issue closed, so the watch ends with this report. */
  readonly ended: boolean;
}

type WatchedDetail = Pick<
  IssueDetail,
  "state" | "assignees" | "comments" | "commentsUnavailable" | "children"
>;

/**
 * What changed since the watch last read the issue. The first read records the issue as it is,
 * except comments: those after the watch started are news, as on a pull request watch.
 */
export function evaluateIssueWatch(
  watch: ThreadIssueWatch,
  detail: WatchedDetail,
): IssueWatchReport {
  const previous = watch.seen;
  const assignees = detail.assignees.map((actor) => actor.login);
  // A tracker that reports no children, or failed to read them, keeps the last known ones.
  const children = detail.children;
  const commentsThrough = previous?.commentsThrough ?? watch.startedAt;
  const toldIds = previous?.commentIds ?? [];
  const through = Date.parse(commentsThrough);
  // An unread conversation says nothing about new comments, so the mark stays.
  const fresh =
    detail.commentsUnavailable === true
      ? []
      : detail.comments.filter((comment) => {
          const at = Date.parse(comment.createdAt);
          return at > through || (at === through && !toldIds.includes(comment.id));
        });
  const latest = Math.max(through, ...fresh.map((comment) => Date.parse(comment.createdAt)));
  const atLatest = fresh.filter((comment) => Date.parse(comment.createdAt) === latest);
  const seen: IssueWatchSeen = {
    state: detail.state,
    assignees,
    commentsThrough: latest === through ? commentsThrough : atLatest[0]!.createdAt,
    commentIds: [...(latest === through ? toldIds : []), ...atLatest.map((comment) => comment.id)],
    children: children?.map((child) => child.key) ?? previous?.children ?? null,
  };

  const changes: Array<IssueWatchChange> = [];
  if (previous !== null) {
    const wasClosed = previous.state.category === "closed";
    const isClosed = detail.state.category === "closed";
    if (!wasClosed && isClosed) changes.push({ kind: "closed", state: detail.state.name });
    else if (wasClosed && !isClosed) changes.push({ kind: "reopened", state: detail.state.name });
    else if (previous.state.name !== detail.state.name) {
      changes.push({ kind: "status", from: previous.state.name, to: detail.state.name });
    }
    const added = assignees.filter((login) => !previous.assignees.includes(login));
    const removed = previous.assignees.filter((login) => !assignees.includes(login));
    if (added.length > 0 || removed.length > 0) changes.push({ kind: "assignees", added, removed });
    const told = previous.children;
    const newChildren =
      told === null || children === undefined
        ? []
        : children.filter((child) => !told.includes(child.key));
    if (newChildren.length > 0) changes.push({ kind: "children", added: newChildren });
  }
  if (fresh.length > 0) changes.push({ kind: "comments", comments: fresh });
  return { changes, seen, ended: changes.some((change) => change.kind === "closed") };
}

function snippet(body: string): string {
  const text = body.replaceAll(/\s+/g, " ").trim();
  if (text.length <= SNIPPET_LENGTH) return text;
  // Half an emoji serializes to a lone surrogate escape, which provider JSON parsers reject.
  const last = text.charCodeAt(SNIPPET_LENGTH - 4);
  const end = last >= 0xd800 && last <= 0xdbff ? SNIPPET_LENGTH - 4 : SNIPPET_LENGTH - 3;
  return `${text.slice(0, end)}...`;
}

function listed<T>(items: ReadonlyArray<T>, line: (item: T) => string): Array<string> {
  const lines = items.slice(0, LISTED_ITEMS).map(line);
  if (items.length > LISTED_ITEMS) lines.push(`  - and ${items.length - LISTED_ITEMS} more`);
  return lines;
}

function changeLines(change: IssueWatchChange): Array<string> {
  switch (change.kind) {
    case "status":
      return [`- Status changed from ${change.from} to ${change.to}.`];
    case "closed":
      return [`- It was closed (${change.state}).`];
    case "reopened":
      return [`- It was reopened (${change.state}).`];
    case "assignees":
      return [
        `- ${[
          change.added.length > 0 ? `Assigned to ${change.added.join(", ")}.` : "",
          change.removed.length > 0 ? `Unassigned from ${change.removed.join(", ")}.` : "",
        ]
          .filter((part) => part !== "")
          .join(" ")}`,
      ];
    case "comments":
      return [
        `- ${change.comments.length} new ${change.comments.length === 1 ? "comment" : "comments"}:`,
        ...listed(
          change.comments,
          (comment) =>
            `  - ${comment.author?.login ?? "someone"}: "${snippet(comment.body)}"${comment.url ? ` ${comment.url}` : ""}`,
        ),
      ];
    case "children":
      return [
        `- New ${change.added.length === 1 ? "child issue" : "child issues"}:`,
        ...listed(change.added, (child) => `  - ${child.displayKey} ${child.title} ${child.url}`),
      ];
  }
}

const SUMMARY: Record<IssueWatchChange["kind"], string> = {
  status: "status changed",
  closed: "closed, stopped watching",
  reopened: "reopened",
  assignees: "assignees changed",
  comments: "new comments",
  children: "new child issues",
};

const WATCHING_CLOSING =
  "Read each item and act on it as your task requires. Watched issues stay linked and watched, so do not link or watch them again. End your turn when you are done, and T3 Code wakes you on the next change. Call unwatch_issue when the issue no longer needs you.";

export type IssueWatchTarget = Pick<ThreadIssueLink, "displayKey" | "url"> & {
  readonly title: string;
};

export type IssueWatchSection =
  | { readonly kind: "report"; readonly issue: IssueWatchTarget; readonly report: IssueWatchReport }
  | { readonly kind: "unreadable"; readonly issue: IssueWatchTarget; readonly failures: number };

/** One wake for everything a sweep found on one thread's watched issues. */
export function issueWatchMessage(
  sections: readonly [IssueWatchSection, ...ReadonlyArray<IssueWatchSection>],
): { readonly text: string; readonly notification: OrchestrationV2Notification } {
  const name = (issue: IssueWatchTarget) => `${issue.displayKey} "${issue.title}" (${issue.url})`;
  const parts = sections.map((section) =>
    section.kind === "unreadable"
      ? `T3 Code stopped watching issue ${name(section.issue)} because it failed to read it ${section.failures} times in a row. Check the tracker connection, then call watch_issue to watch it again.`
      : [
          `Update on issue ${name(section.issue)}, which T3 Code is watching for you:`,
          ...section.report.changes.flatMap(changeLines),
          ...(section.report.ended
            ? ["T3 Code stopped watching it because it closed. Call watch_issue if it reopens."]
            : []),
        ].join("\n"),
  );
  const watching = sections.some((section) => section.kind === "report" && !section.report.ended);
  const summary = sections.map((section) =>
    section.kind === "unreadable"
      ? `${section.issue.displayKey}: stopped watching, could not read it`
      : `${section.issue.displayKey}: ${section.report.changes.map((change) => SUMMARY[change.kind]).join(", ")}`,
  );
  return {
    text: [...parts, ...(watching ? [WATCHING_CLOSING] : [])].join("\n\n"),
    notification: {
      source: { kind: "monitor" },
      outcome: sections.some((section) => section.kind === "unreadable") ? "failed" : "updated",
      summary: summary.join("; "),
    },
  };
}
