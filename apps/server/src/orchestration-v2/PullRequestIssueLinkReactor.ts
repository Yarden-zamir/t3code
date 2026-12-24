/**
 * Links issues a thread's pull request title names, such as `QCDI-9296: Fix login`. A key counts
 * only when a connected tracker account reaches its project, so `UTF-8` is never looked up. An
 * unlinked issue is dismissed, and a scan never links it again.
 */
import {
  issueTrackerBindingScopes,
  type IssueError,
  type IssueTrackerAccountId,
  type IssueTrackerConnectionList,
  type IssueTrackerKind,
} from "@t3tools/contracts/issue";
import { ProjectId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2DomainEvent } from "@t3tools/contracts/orchestrationV2";
import type { ThreadPullRequestLink } from "@t3tools/contracts/threadPullRequest";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FiberMap from "effect/FiberMap";
import * as Layer from "effect/Layer";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import * as IssueService from "../issue/IssueService.ts";
import * as IssueTrackerConnections from "../issue/IssueTrackerConnections.ts";
import { forkParked } from "../serverActivation.ts";
import { threadPullRequestKeyOf } from "../sourceControl/threadPullRequests.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ThreadIssueService from "./ThreadIssueService.ts";

// Listing probes every account with its tracker, so scans share one listing for a while.
const CONNECTIONS_TTL = Duration.minutes(10);

// Jira and Linear both key an issue as its project or team key, a dash, and a number.
const ISSUE_KEY = /\b([A-Z][A-Z0-9_]*)-([1-9][0-9]*)\b/giu;

/** Issue-key-shaped words in a title, upper-cased and without repeats. */
export function issueKeysIn(title: string): ReadonlyArray<{ scope: string; key: string }> {
  const keys = new Map<string, { scope: string; key: string }>();
  for (const [, prefix, number] of title.matchAll(ISSUE_KEY)) {
    if (prefix === undefined || number === undefined) continue;
    const scope = prefix.toUpperCase();
    keys.set(`${scope}-${number}`, { scope, key: `${scope}-${number}` });
  }
  return [...keys.values()];
}

/** A key that a connected account can read, with every account that reads its project. */
export interface PullRequestIssueCandidate {
  readonly tracker: IssueTrackerKind;
  readonly host: string;
  readonly scope: string;
  readonly key: string;
  /** Null is a tracker's first account. */
  readonly accountIds: ReadonlyArray<IssueTrackerAccountId | null>;
}

export function pullRequestIssueCandidates(
  keys: ReadonlyArray<{ scope: string; key: string }>,
  connections: IssueTrackerConnectionList,
): ReadonlyArray<PullRequestIssueCandidate> {
  const accounts = [...connections.trackers, ...(connections.accounts ?? [])].filter(
    (account) => account.connected,
  );
  const candidates = new Map<string, PullRequestIssueCandidate>();
  for (const { scope, key } of keys) {
    for (const account of accounts) {
      const reached = account.scopes.find((candidate) => candidate.key.toUpperCase() === scope);
      if (reached === undefined) continue;
      const id = `${account.tracker}\0${key}`;
      const existing = candidates.get(id);
      candidates.set(id, {
        tracker: account.tracker,
        host: account.host,
        scope: reached.key,
        key,
        accountIds: [...(existing?.accountIds ?? []), account.accountId ?? null],
      });
    }
  }
  return [...candidates.values()];
}

/**
 * The projects to read a candidate through, one per account that reaches it: the thread's own
 * project first, then a project bound to each other account. A read names a project, not an
 * account, so an account no project is bound to serves only through an unbound thread project.
 */
function readingProjects(
  candidate: PullRequestIssueCandidate,
  threadProjectId: ProjectId,
  connections: IssueTrackerConnectionList,
): ReadonlyArray<ProjectId> {
  const bound = [
    ...Object.entries(connections.bindings),
    ...Object.entries(connections.accountBindings ?? {}),
  ]
    .filter(([, binding]) => binding.tracker === candidate.tracker)
    .map(([projectId, binding]) => ({
      projectId: ProjectId.make(projectId),
      accountId: binding.accountId ?? null,
      namesScope: issueTrackerBindingScopes(binding).some(
        (scope) => scope.toUpperCase() === candidate.scope.toUpperCase(),
      ),
    }));
  // An unbound project reads with the tracker's first account.
  const threadAccount =
    bound.find((binding) => binding.projectId === threadProjectId)?.accountId ?? null;
  const tried = new Set<IssueTrackerAccountId | null>();
  const projects: Array<ProjectId> = [];
  for (const { projectId, accountId } of [
    { projectId: threadProjectId, accountId: threadAccount },
    ...bound.filter((binding) => binding.namesScope),
    ...bound.filter((binding) => !binding.namesScope),
  ]) {
    if (tried.has(accountId) || !candidate.accountIds.includes(accountId)) continue;
    tried.add(accountId);
    projects.push(projectId);
  }
  return projects;
}

const isNotFound = (error: IssueError) =>
  error._tag === "IssueOperationError" && error.reason === "not-found";

const scanKeyOf = (threadId: ThreadId, link: ThreadPullRequestLink) =>
  `${threadId}\0${threadPullRequestKeyOf(link)}`;

export class PullRequestIssueLinkReactor extends Context.Service<
  PullRequestIssueLinkReactor,
  {
    /** Scans each link synced from now on, and every current link once. */
    readonly start: () => Effect.Effect<void, never, Scope.Scope>;
    readonly handle: (event: OrchestrationV2DomainEvent) => Effect.Effect<void>;
  }
>()("t3/orchestration-v2/PullRequestIssueLinkReactor") {}

const make = Effect.gen(function* () {
  const engine = yield* Orchestrator.OrchestratorV2;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const connections = yield* IssueTrackerConnections.IssueTrackerConnections;
  const issues = yield* IssueService.IssueService;
  const threadIssues = yield* ThreadIssueService.ThreadIssueService;
  const listConnections = yield* Effect.cachedWithTTL(connections.list, (exit) =>
    Exit.isSuccess(exit) ? CONNECTIONS_TTL : Duration.zero,
  );
  // In memory only, so each start reads a not-found or failed key once more. Linked and
  // dismissed keys cost nothing. Persist the scanned titles if restart reads hit rate limits.
  const scannedTitles = new Map<string, string>();

  const linkCandidate = Effect.fnUntraced(function* (
    threadId: ThreadId,
    candidate: PullRequestIssueCandidate,
    projectIds: ReadonlyArray<ProjectId>,
  ) {
    let failure: IssueError | null = null;
    for (const projectId of projectIds) {
      const ref = {
        projectId,
        tracker: candidate.tracker,
        host: candidate.host,
        scope: candidate.scope,
        key: candidate.key,
      };
      const read = yield* issues.linkMetadata(ref).pipe(Effect.result);
      if (read._tag === "Failure") {
        if (!isNotFound(read.failure)) failure = read.failure;
        continue;
      }
      yield* threadIssues.link({
        threadId,
        ref,
        url: read.success.url,
        displayKey: read.success.displayKey,
        title: read.success.title,
        source: "pull-request",
      });
      return;
    }
    // Not found through every account is final; any other failure is tried on the next sync.
    if (failure !== null) return yield* failure;
  });

  const scan = Effect.fnUntraced(function* (threadId: ThreadId, link: ThreadPullRequestLink) {
    if (link.source === "stack-dismissed" || link.snapshot === null) return;
    const scanKey = scanKeyOf(threadId, link);
    const title = link.snapshot.title;
    if (scannedTitles.get(scanKey) === title) return;
    const keys = issueKeysIn(title);
    if (keys.length > 0) {
      const thread = yield* projections.findThread(threadId);
      if (thread === null) return;
      // Compared by key text alone: two trackers rarely share a key.
      const known = new Set(
        [...(thread.issues ?? []), ...(thread.dismissedIssues ?? [])].map((issue) =>
          issue.key.toUpperCase(),
        ),
      );
      const open = keys.filter(({ key }) => !known.has(key));
      if (open.length > 0) {
        const listed = yield* listConnections;
        yield* Effect.forEach(
          pullRequestIssueCandidates(open, listed),
          (candidate) =>
            linkCandidate(
              threadId,
              candidate,
              readingProjects(candidate, thread.projectId, listed),
            ),
          { discard: true },
        );
      }
    }
    scannedTitles.set(scanKey, title);
  });

  const logFailure = (threadId: ThreadId) =>
    Effect.catch((cause) =>
      Effect.logWarning("linking issues from a pull request title failed", { threadId, cause }),
    );

  const handle: PullRequestIssueLinkReactor["Service"]["handle"] = Effect.fn(
    "PullRequestIssueLinkReactor.handle",
  )(function* (event) {
    if (event.type !== "thread.pull-request-link-updated") return;
    yield* scan(event.threadId, event.payload).pipe(logFailure(event.threadId));
  });

  // A sync dispatches only when a pull request changed, so links that settled before this
  // feature, or before a restart cleared `scannedTitles`, are scanned once at start.
  const backfill = Effect.fn("PullRequestIssueLinkReactor.backfill")(function* () {
    const threads = yield* projections.getThreadsWithPullRequests();
    for (const thread of threads) {
      for (const link of thread.pullRequests ?? []) {
        yield* scan(thread.id, link).pipe(logFailure(thread.id));
      }
    }
  });

  const start: PullRequestIssueLinkReactor["Service"]["start"] = Effect.fn(
    "PullRequestIssueLinkReactor.start",
  )(function* () {
    // One scan per pull request link; a newer snapshot replaces a scan still running.
    const scans = yield* FiberMap.make<string>();
    yield* forkParked(
      Stream.runForEach(engine.streamDomainEvents, (event) =>
        event.type === "thread.pull-request-link-updated"
          ? FiberMap.run(
              scans,
              scanKeyOf(event.threadId, event.payload),
            )(handle(event)).pipe(Effect.asVoid)
          : Effect.void,
      ).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("pull request issue link event stream failed", { cause }),
        ),
      ),
    );
    yield* forkParked(
      backfill().pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("pull request issue link backfill failed", { cause }),
        ),
      ),
    );
  });

  return PullRequestIssueLinkReactor.of({ start, handle });
});

export const layer = Layer.effect(PullRequestIssueLinkReactor, make);
