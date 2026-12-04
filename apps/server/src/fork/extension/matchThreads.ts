import {
  type BrowserExtensionCardIssue,
  type BrowserExtensionCardPullRequest,
  type BrowserExtensionEnvironmentInfo,
  type BrowserExtensionMatchQuery,
  type BrowserExtensionMatchReason,
  type BrowserExtensionThreadCard,
  type BrowserExtensionThreadStatus,
  type BrowserExtensionWatchTarget,
  isDelegatedAppThread,
  isListedThreadLineage,
  type OrchestrationProjectShell,
  type OrchestrationV2ThreadShell,
  type ProjectId,
  type ProviderInstanceId,
  type RepositoryIdentity,
} from "@t3tools/contracts";
import { threadPullRequestsOf } from "../../sourceControl/threadPullRequests.ts";
import * as DateTime from "effect/DateTime";
import { backgroundWorkHoldsCompletion } from "@t3tools/shared/orchestrationV2PendingBackgroundWork";

export interface MatchProjectContext {
  readonly project: OrchestrationProjectShell;
  readonly repositoryIdentity: RepositoryIdentity | null;
  readonly faviconDataUrl: string | null;
}

export interface MatchThreadsInput {
  readonly query: BrowserExtensionMatchQuery;
  readonly threads: ReadonlyArray<OrchestrationV2ThreadShell>;
  readonly projects: ReadonlyMap<ProjectId, MatchProjectContext>;
  readonly environment: BrowserExtensionEnvironmentInfo;
  readonly includeArchived: boolean;
  readonly includeSubagents: boolean;
  readonly limit: number;
  readonly nowMs: number;
}

export interface RecentThreadsInput {
  readonly search: string;
  readonly threads: ReadonlyArray<OrchestrationV2ThreadShell>;
  readonly projects: ReadonlyMap<ProjectId, MatchProjectContext>;
  readonly environment: BrowserExtensionEnvironmentInfo;
  readonly includeArchived: boolean;
  readonly includeSubagents: boolean;
  readonly limit: number;
  readonly nowMs: number;
}

const JIRA_KEY_PATTERN = /\b([A-Z][A-Z0-9_]+-[1-9][0-9]*)\b/gi;

function normalizeHost(value: string | null | undefined, fallback: string): string {
  const trimmed = value?.trim().toLowerCase();
  return trimmed && trimmed.length > 0 ? trimmed : fallback;
}

function normalizeRepoSlug(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/^\/+|\/+$/g, "")
    .replace(/\.git$/, "");
}

function projectRepoKeys(identity: RepositoryIdentity | null | undefined): ReadonlyArray<string> {
  if (!identity) return [];
  const keys = new Set<string>();
  const add = (raw: string | null | undefined) => {
    const trimmed = raw
      ?.trim()
      .toLowerCase()
      .replace(/\.git$/, "");
    if (trimmed) keys.add(trimmed);
  };
  add(identity.canonicalKey);
  add(identity.origin?.canonicalKey);
  if (identity.owner && identity.name) {
    add(`github.com/${identity.owner}/${identity.name}`);
  }
  return [...keys];
}

function projectMatchesRepository(
  identity: RepositoryIdentity | null | undefined,
  host: string,
  repository: string,
): boolean {
  const normalizedHost = normalizeHost(host, "github.com");
  const normalizedRepo = normalizeRepoSlug(repository);
  const fullKey = `${normalizedHost}/${normalizedRepo}`;
  for (const key of projectRepoKeys(identity)) {
    if (key === fullKey || key === normalizedRepo || key.endsWith(`/${normalizedRepo}`)) {
      return true;
    }
  }
  return false;
}

function extractJiraKeys(text: string | null | undefined): ReadonlySet<string> {
  const keys = new Set<string>();
  if (!text) return keys;
  JIRA_KEY_PATTERN.lastIndex = 0;
  for (const match of text.matchAll(JIRA_KEY_PATTERN)) {
    const key = match[1]?.toUpperCase();
    if (key) keys.add(key);
  }
  return keys;
}

function textMentionsKey(text: string | null | undefined, keyUpper: string): boolean {
  if (!text) return false;
  return extractJiraKeys(text).has(keyUpper);
}

function hostnameOfUrl(rawUrl: string | null | undefined): string | null {
  if (!rawUrl) return null;
  try {
    return new URL(rawUrl).hostname.toLowerCase();
  } catch {
    return null;
  }
}

function isoString(value: unknown): string | null {
  if (typeof value === "string") return value;
  if (value !== null && typeof value === "object" && "epochMillis" in value) {
    const millis = (value as { readonly epochMillis: number }).epochMillis;
    if (Number.isFinite(millis)) return DateTime.formatIso(DateTime.makeUnsafe(millis));
  }
  return null;
}

function toEpochMs(value: unknown): number {
  if (typeof value === "string") {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : 0;
  }
  if (value !== null && typeof value === "object" && "epochMillis" in value) {
    const millis = (value as { readonly epochMillis: number }).epochMillis;
    return Number.isFinite(millis) ? millis : 0;
  }
  return 0;
}

function isSubagentOrHiddenThread(thread: OrchestrationV2ThreadShell): boolean {
  return !isListedThreadLineage(thread.lineage) || isDelegatedAppThread(thread);
}

function deriveThreadCardStatus(thread: OrchestrationV2ThreadShell): {
  readonly status: BrowserExtensionThreadStatus;
  readonly statusStartedAt: string | null;
  readonly unread: boolean;
  readonly woke: boolean;
  readonly settled: boolean;
} {
  const pendingReq = thread.pendingRuntimeRequest;
  const hasPendingApproval =
    pendingReq !== null && pendingReq.kind !== "user_input" && pendingReq.kind !== "auth_refresh";
  const hasPendingInput = pendingReq?.kind === "user_input";
  const pendingTasks = thread.pendingBackgroundTasks ?? [];
  const parkAtIdle = backgroundWorkHoldsCompletion(pendingTasks) && thread.status !== "failed";
  const runtimeStatus = parkAtIdle ? "idle" : (thread.activityRunStatus ?? thread.status);

  const lastVisitedMs = toEpochMs(thread.lastVisitedAt);
  const completedMs = toEpochMs(thread.latestRunCompletedAt);
  const settled =
    thread.settledOverride === "settled" ||
    (thread.settledOverride !== "active" && thread.settledAt !== null);
  const unread =
    completedMs > 0 &&
    completedMs > lastVisitedMs &&
    thread.status !== "interrupted" &&
    thread.status !== "cancelled" &&
    thread.status !== "failed";
  const woke =
    !settled &&
    thread.latestRunBackgroundWake === true &&
    completedMs > 0 &&
    completedMs > lastVisitedMs;

  let status: BrowserExtensionThreadStatus = "ready";
  let statusStartedAt: string | null = null;

  if (hasPendingApproval) {
    status = "approval";
  } else if (hasPendingInput) {
    status = "input";
  } else if ((thread.pendingGuestMessageCount ?? 0) > 0) {
    status = "request";
  } else if (runtimeStatus === "running" && thread.blockedOnThreadWait === true) {
    status = "waiting";
    statusStartedAt =
      isoString(thread.latestRunCompletedAt) ?? isoString(thread.activityRunStartedAt);
  } else if (runtimeStatus === "preparing") {
    status = "preparing";
    statusStartedAt =
      isoString(thread.activityRunStartedAt) ??
      isoString(thread.latestRunStartedAt) ??
      isoString(thread.latestRunRequestedAt);
  } else if (
    runtimeStatus === "queued" ||
    runtimeStatus === "starting" ||
    runtimeStatus === "running" ||
    runtimeStatus === "waiting"
  ) {
    status = "working";
    statusStartedAt =
      isoString(thread.activityRunStartedAt) ??
      isoString(thread.latestRunStartedAt) ??
      isoString(thread.latestRunRequestedAt);
  } else if (parkAtIdle) {
    status = "waiting";
    statusStartedAt = isoString(thread.latestRunCompletedAt) ?? isoString(thread.updatedAt);
  } else if (runtimeStatus === "failed") {
    const failureSeen = lastVisitedMs > 0 && completedMs > 0 && completedMs <= lastVisitedMs;
    if (!failureSeen) {
      status = thread.lastErrorClass === "usage_limit" ? "limited" : "failed";
    }
  }

  return { status, statusStartedAt, unread, woke, settled };
}

function statusAttentionBonus(
  status: BrowserExtensionThreadStatus,
  unread: boolean,
  woke: boolean,
): number {
  switch (status) {
    case "approval":
    case "input":
    case "request":
      return 55;
    case "working":
    case "preparing":
      return 40;
    case "failed":
    case "limited":
      return 30;
    case "waiting":
      return 25;
    case "ready":
      return unread || woke ? 15 : 0;
  }
}

function recencyBonus(activityMs: number, nowMs: number): number {
  if (activityMs <= 0) return 0;
  const ageHours = Math.max(0, (nowMs - activityMs) / 3_600_000);
  // Bounded 0..40 boost favoring threads active in the last few hours/days.
  return Math.round(40 / (1 + Math.log1p(ageHours / 2)));
}

function providerIdsForThread(
  thread: OrchestrationV2ThreadShell,
): ReadonlyArray<ProviderInstanceId> {
  const ids: ProviderInstanceId[] = [];
  const history = thread.providerInstanceHistory ?? [];
  for (const id of history) {
    if (!ids.includes(id)) ids.push(id);
  }
  const current = thread.providerInstanceId ?? thread.modelSelection?.instanceId;
  if (current) {
    const existingIndex = ids.indexOf(current);
    if (existingIndex >= 0) ids.splice(existingIndex, 1);
    ids.push(current);
  }
  return ids.slice(-3);
}

function activePullRequestLinks(thread: OrchestrationV2ThreadShell) {
  return threadPullRequestsOf(thread).filter((link) => link.source !== "stack-dismissed");
}

function buildThreadCard(input: {
  readonly thread: OrchestrationV2ThreadShell;
  readonly projectCtx: MatchProjectContext | undefined;
  readonly environment: BrowserExtensionEnvironmentInfo;
  readonly matchReason: BrowserExtensionMatchReason;
  readonly relevanceScore: number;
  readonly linkedWatchTarget: BrowserExtensionWatchTarget | null;
}): BrowserExtensionThreadCard {
  const { thread, projectCtx, environment } = input;
  const derived = deriveThreadCardStatus(thread);
  const createdAt = isoString(thread.createdAt) ?? DateTime.formatIso(DateTime.makeUnsafe(0));
  const updatedAt = isoString(thread.updatedAt) ?? createdAt;
  const activityMs = Math.max(
    toEpochMs(thread.updatedAt),
    toEpochMs(thread.latestRunCompletedAt),
    toEpochMs(thread.latestUserMessageAt),
  );
  const activityAt =
    activityMs > 0 ? DateTime.formatIso(DateTime.makeUnsafe(activityMs)) : updatedAt;
  const prLinks = activePullRequestLinks(thread);
  const pullRequests: BrowserExtensionCardPullRequest[] = prLinks.map((link) => ({
    repository: link.repository,
    number: link.number,
    url: link.url,
    state: link.snapshot?.state ?? null,
    watching: link.watch !== undefined,
  }));
  const issues: BrowserExtensionCardIssue[] = (thread.issues ?? []).map((issue) => ({
    tracker: issue.tracker,
    key: issue.key,
    displayKey: issue.displayKey,
    title: issue.title,
    url: issue.url,
    watching: issue.watch !== undefined,
  }));

  const pendingTasks = thread.pendingBackgroundTasks ?? [];
  const subagentTasks = pendingTasks.filter((task) => task.kind === "subagent").length;
  const backgroundTaskCount = pendingTasks.length > 0 ? pendingTasks.length : null;
  const subagentCount = subagentTasks > 0 ? subagentTasks : null;
  const plan =
    thread.hasActionableProposedPlan && derived.status === "ready"
      ? ("ready" as const)
      : thread.interactionMode === "plan"
        ? ("mode" as const)
        : null;
  const goal =
    thread.goal && thread.goal.status !== "complete"
      ? { objective: thread.goal.objective, status: thread.goal.status }
      : null;

  return {
    id: thread.id,
    environmentId: environment.environmentId,
    environmentLabel: environment.label,
    environmentMachine: environment.machine,
    projectId: thread.projectId,
    projectTitle: projectCtx?.project.title ?? "",
    projectIcon: projectCtx?.project.projectIcon ?? null,
    projectFaviconDataUrl: projectCtx?.faviconDataUrl ?? null,
    title: thread.title || "Untitled thread",
    branch: thread.branch,
    hasWorktree: Boolean(thread.worktreePath?.trim()),
    createdAt,
    updatedAt,
    activityAt,
    archived: thread.archivedAt !== null,
    settled: derived.settled,
    pinned: thread.pinnedAt !== null && thread.pinnedAt !== undefined,
    unread: derived.unread,
    woke: derived.woke,
    status: derived.status,
    statusStartedAt: derived.statusStartedAt,
    goal,
    subagent: isSubagentOrHiddenThread(thread),
    lineage: thread.lineage.relationshipToParent,
    modelLabel: thread.modelSelection?.model ?? "",
    runtimeMode: thread.runtimeMode,
    plan,
    backgroundTaskCount,
    subagentCount,
    messageCount: thread.visibleItemCount > 0 ? thread.visibleItemCount : null,
    lastError: derived.status === "failed" ? (thread.lastError ?? null) : null,
    limitResetAt:
      thread.lastErrorClass === "usage_limit" ? isoString(thread.usageLimitResetAt) : null,
    providerIds: providerIdsForThread(thread),
    pullRequests,
    issues,
    matchReason: input.matchReason,
    relevanceScore: input.relevanceScore,
    linkedWatchTarget: input.linkedWatchTarget,
  };
}

interface ThreadMatchCandidate {
  readonly matchReason: BrowserExtensionMatchReason;
  readonly baseScore: number;
  readonly linkedWatchTarget: BrowserExtensionWatchTarget | null;
}

interface CompiledIssueQueryRegexes {
  readonly hashRef: RegExp;
  readonly branchRef: RegExp;
}

function compileIssueRegexes(query: BrowserExtensionMatchQuery): CompiledIssueQueryRegexes | null {
  if (query.kind !== "github-issue") return null;
  return {
    hashRef: new RegExp(`(?:^|[^\\w#])#${query.number}(?!\\d)`),
    branchRef: new RegExp(`(?:^|[^\\d])${query.number}(?!\\d)`),
  };
}

function evaluateThreadMatch(
  query: BrowserExtensionMatchQuery,
  thread: OrchestrationV2ThreadShell,
  projectCtx: MatchProjectContext | undefined,
  issueRegexes: CompiledIssueQueryRegexes | null,
): ThreadMatchCandidate | null {
  const prLinks = activePullRequestLinks(thread);
  const issueLinks = thread.issues ?? [];
  const repoIdentity = projectCtx?.repositoryIdentity ?? projectCtx?.project.repositoryIdentity;

  switch (query.kind) {
    case "github-pr": {
      const host = normalizeHost(query.host, "github.com");
      const repo = normalizeRepoSlug(query.repository);

      // Tier 1: direct pull request link.
      const directPr = prLinks.find(
        (link) =>
          normalizeHost(link.host, "github.com") === host &&
          normalizeRepoSlug(link.repository) === repo &&
          link.number === query.number,
      );
      if (directPr) {
        const sourceBonus =
          directPr.source === "manual" ||
          directPr.source === "created" ||
          directPr.source === "agent"
            ? 80
            : 40;
        const watchBonus = directPr.watch !== undefined ? 30 : 0;
        const state = directPr.snapshot?.state;
        return {
          matchReason: "pr-link",
          baseScore: 1000 + sourceBonus + watchBonus,
          linkedWatchTarget: {
            kind: "pull-request",
            host: directPr.host,
            repository: directPr.repository,
            number: directPr.number,
            watching: directPr.watch !== undefined,
            ended: state === "merged" || state === "closed",
          },
        };
      }

      const branchPr = thread.branchPullRequest;
      if (
        branchPr &&
        normalizeRepoSlug(branchPr.repository) === repo &&
        branchPr.number === query.number &&
        !threadPullRequestsOf(thread).some(
          (link) =>
            link.source === "stack-dismissed" &&
            normalizeRepoSlug(link.repository) === repo &&
            link.number === query.number,
        )
      ) {
        return {
          matchReason: "pr-link",
          baseScore: 1030,
          linkedWatchTarget: null,
        };
      }

      // Tier 2: cross-link via Jira issue key in PR title or head branch.
      const prJiraKeys = new Set<string>([
        ...extractJiraKeys(query.title),
        ...extractJiraKeys(query.headBranch),
      ]);
      if (prJiraKeys.size > 0) {
        const linkedJira = issueLinks.find(
          (issue) => issue.tracker === "jira" && prJiraKeys.has(issue.key.toUpperCase()),
        );
        if (linkedJira) {
          return {
            matchReason: "cross-link",
            baseScore: 680 + (linkedJira.watch !== undefined ? 20 : 0),
            linkedWatchTarget: null,
          };
        }
      }

      // Tier 3: same repository + exact head branch match.
      const headBranch = query.headBranch?.trim();
      if (headBranch && projectMatchesRepository(repoIdentity, host, repo)) {
        const matchesRecordedBranch = thread.branch === headBranch;
        const matchesPrBranch = prLinks.some((link) => link.snapshot?.headBranch === headBranch);
        if (matchesRecordedBranch || matchesPrBranch) {
          return {
            matchReason: "branch",
            baseScore: matchesRecordedBranch ? 440 : 410,
            linkedWatchTarget: null,
          };
        }
      }
      return null;
    }

    case "github-issue": {
      const host = normalizeHost(query.host, "github.com");
      const repo = normalizeRepoSlug(query.repository);
      const numberKey = String(query.number);

      // Tier 1: direct GitHub issue link.
      const directIssue = issueLinks.find(
        (issue) =>
          issue.tracker === "github" &&
          normalizeHost(issue.host, "github.com") === host &&
          normalizeRepoSlug(issue.scope) === repo &&
          issue.key.trim() === numberKey,
      );
      if (directIssue) {
        return {
          matchReason: "issue-link",
          baseScore: 1060 + (directIssue.watch !== undefined ? 30 : 0),
          linkedWatchTarget: {
            kind: "issue",
            tracker: directIssue.tracker,
            host: directIssue.host,
            scope: directIssue.scope,
            key: directIssue.key,
            watching: directIssue.watch !== undefined,
          },
        };
      }

      // Tier 2: thread in same repo referencing `#<number>` in PR title, branch, or thread title.
      if (projectMatchesRepository(repoIdentity, host, repo) && issueRegexes) {
        const { hashRef, branchRef } = issueRegexes;
        const prTitleMatch = prLinks.some(
          (link) => link.snapshot?.title && hashRef.test(link.snapshot.title),
        );
        const titleMatch = hashRef.test(thread.title);
        const branchMatch =
          thread.branch !== null &&
          /issue|fix|bug|feat/i.test(thread.branch) &&
          branchRef.test(thread.branch);
        if (prTitleMatch || titleMatch || branchMatch) {
          return {
            matchReason: "cross-link",
            baseScore: prTitleMatch ? 640 : 600,
            linkedWatchTarget: null,
          };
        }
      }
      return null;
    }

    case "jira-issue": {
      const keyUpper = query.key.trim().toUpperCase();
      const queryHost = query.host?.trim().toLowerCase() || null;

      // Tier 1: direct Jira issue link.
      const directJira = issueLinks.find((issue) => {
        if (issue.tracker !== "jira" || issue.key.trim().toUpperCase() !== keyUpper) return false;
        if (!queryHost) return true;
        const linkHost = hostnameOfUrl(issue.url);
        return linkHost === null || linkHost === queryHost;
      });
      if (directJira) {
        const hostBonus = queryHost && hostnameOfUrl(directJira.url) === queryHost ? 20 : 0;
        const watchBonus = directJira.watch !== undefined ? 30 : 0;
        return {
          matchReason: "issue-link",
          baseScore: 1060 + hostBonus + watchBonus,
          linkedWatchTarget: {
            kind: "issue",
            tracker: directJira.tracker,
            host: directJira.host,
            scope: directJira.scope,
            key: directJira.key,
            watching: directJira.watch !== undefined,
          },
        };
      }

      // Tier 2: cross-link via PR title, git branch, or thread title mentioning the Jira key.
      const prMentions = prLinks.some(
        (link) =>
          textMentionsKey(link.snapshot?.title, keyUpper) ||
          textMentionsKey(link.snapshot?.headBranch, keyUpper),
      );
      if (prMentions) {
        return {
          matchReason: "cross-link",
          baseScore: 700,
          linkedWatchTarget: null,
        };
      }
      if (textMentionsKey(thread.branch, keyUpper)) {
        return {
          matchReason: "cross-link",
          baseScore: 660,
          linkedWatchTarget: null,
        };
      }
      if (textMentionsKey(thread.title, keyUpper)) {
        return {
          matchReason: "cross-link",
          baseScore: 620,
          linkedWatchTarget: null,
        };
      }
      return null;
    }

    case "github-branch": {
      const host = normalizeHost(query.host, "github.com");
      const repo = normalizeRepoSlug(query.repository);
      if (!projectMatchesRepository(repoIdentity, host, repo)) return null;
      const targetBranch = query.branch.trim();
      if (thread.branch === targetBranch) {
        return {
          matchReason: "branch",
          baseScore: 800,
          linkedWatchTarget: null,
        };
      }
      if (prLinks.some((link) => link.snapshot?.headBranch === targetBranch)) {
        return {
          matchReason: "branch",
          baseScore: 750,
          linkedWatchTarget: null,
        };
      }
      return null;
    }

    case "github-repo": {
      const host = normalizeHost(query.host, "github.com");
      const repo = normalizeRepoSlug(query.repository);
      if (
        projectMatchesRepository(repoIdentity, host, repo) ||
        prLinks.some(
          (link) =>
            normalizeHost(link.host, "github.com") === host &&
            normalizeRepoSlug(link.repository) === repo,
        )
      ) {
        return {
          matchReason: "repository",
          baseScore: 200,
          linkedWatchTarget: null,
        };
      }
      return null;
    }
  }
}

function finalizeAndSort(
  candidates: ReadonlyArray<{
    readonly card: BrowserExtensionThreadCard;
    readonly activityMs: number;
  }>,
  limit: number,
): ReadonlyArray<BrowserExtensionThreadCard> {
  return [...candidates]
    .sort((left, right) => {
      if (right.card.relevanceScore !== left.card.relevanceScore) {
        return right.card.relevanceScore - left.card.relevanceScore;
      }
      if (right.activityMs !== left.activityMs) {
        return right.activityMs - left.activityMs;
      }
      return left.card.id.localeCompare(right.card.id);
    })
    .slice(0, limit)
    .map((entry) => entry.card);
}

export function matchThreadsForQuery(
  input: MatchThreadsInput,
): ReadonlyArray<BrowserExtensionThreadCard> {
  const nowMs = input.nowMs;
  const issueRegexes = compileIssueRegexes(input.query);
  const matched: Array<{
    readonly card: BrowserExtensionThreadCard;
    readonly activityMs: number;
  }> = [];

  for (const thread of input.threads) {
    if (thread.deletedAt !== null) continue;
    if (!input.includeArchived && thread.archivedAt !== null) continue;
    const isSubagent = isSubagentOrHiddenThread(thread);
    if (!input.includeSubagents && isSubagent) continue;

    const projectCtx = input.projects.get(thread.projectId);
    const match = evaluateThreadMatch(input.query, thread, projectCtx, issueRegexes);
    if (!match) continue;

    const derived = deriveThreadCardStatus(thread);
    const activityMs = Math.max(
      toEpochMs(thread.updatedAt),
      toEpochMs(thread.latestRunCompletedAt),
      toEpochMs(thread.latestUserMessageAt),
    );
    const score =
      match.baseScore +
      statusAttentionBonus(derived.status, derived.unread, derived.woke) +
      recencyBonus(activityMs, nowMs) -
      (isSubagent ? 250 : 0) -
      (thread.archivedAt !== null ? 90 : 0) -
      (derived.settled ? 35 : 0);

    matched.push({
      card: buildThreadCard({
        thread,
        projectCtx,
        environment: input.environment,
        matchReason: match.matchReason,
        relevanceScore: score,
        linkedWatchTarget: match.linkedWatchTarget,
      }),
      activityMs,
    });
  }

  return finalizeAndSort(matched, input.limit);
}

export function listRecentThreadCards(
  input: RecentThreadsInput,
): ReadonlyArray<BrowserExtensionThreadCard> {
  const nowMs = input.nowMs;
  const needle = input.search.trim().toLowerCase();
  const candidates: Array<{
    readonly card: BrowserExtensionThreadCard;
    readonly activityMs: number;
  }> = [];

  for (const thread of input.threads) {
    if (thread.deletedAt !== null) continue;
    if (!input.includeArchived && thread.archivedAt !== null) continue;
    const isSubagent = isSubagentOrHiddenThread(thread);
    if (!input.includeSubagents && isSubagent) continue;

    const projectCtx = input.projects.get(thread.projectId);
    if (needle.length > 0) {
      const haystack = [
        thread.title,
        thread.branch ?? "",
        projectCtx?.project.title ?? "",
        ...activePullRequestLinks(thread).map((pr) => `${pr.repository}#${pr.number}`),
        ...(thread.issues ?? []).map((issue) => `${issue.displayKey} ${issue.title}`),
      ]
        .join("\n")
        .toLowerCase();
      if (!haystack.includes(needle)) continue;
    }

    const derived = deriveThreadCardStatus(thread);
    const activityMs = Math.max(
      toEpochMs(thread.updatedAt),
      toEpochMs(thread.latestRunCompletedAt),
      toEpochMs(thread.latestUserMessageAt),
    );
    const score =
      100 +
      statusAttentionBonus(derived.status, derived.unread, derived.woke) +
      recencyBonus(activityMs, nowMs) -
      (isSubagent ? 250 : 0) -
      (thread.archivedAt !== null ? 90 : 0) -
      (derived.settled ? 35 : 0);

    candidates.push({
      card: buildThreadCard({
        thread,
        projectCtx,
        environment: input.environment,
        matchReason: "recent",
        relevanceScore: score,
        linkedWatchTarget: null,
      }),
      activityMs,
    });
  }

  return finalizeAndSort(candidates, input.limit);
}
