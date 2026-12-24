/**
 * Fork feature: the changelog of the fork releases, the upstream commits that fork main does not
 * have yet, and the open pull request of the merge agent. Reads go through the server's GitHub client, so they use
 * the credential of `gh` on this machine. See docs/fork/features.md "Changelog".
 *
 * @module fork/ForkChangelog
 */
import {
  FORK_CHANGELOG_REPOSITORIES,
  FORK_SYNC_PULL_REQUEST_TITLE,
  ForkChangelogError,
  type ForkReleaseChanges,
  type ForkReleaseChangesInput,
  type ForkReleaseList,
  type ForkSyncPullRequest,
  type ForkUpstreamPending,
} from "@t3tools/contracts/forkChangelog";
import * as GitHubRest from "@t3tools/source-control-github/server/GitHubRest";
import * as Cache from "effect/Cache";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";

import * as BackgroundNetwork from "./BackgroundNetwork.ts";

import {
  GitHubCompare,
  GitHubPullRequests,
  GitHubReleases,
  GitHubWorkflowRuns,
  forkWorkflowState,
  markForkCommits,
  orderForkReleases,
  upstreamCommitsIn,
} from "./forkChangelogGitHub.ts";

const HOST = "github.com";
const FORK_REPOSITORY = FORK_CHANGELOG_REPOSITORIES.fork;
const UPSTREAM_REPOSITORY = FORK_CHANGELOG_REPOSITORIES.upstream;
/** A compare across the fork network names a ref as `owner:name:ref`. */
const FORK_REF_PREFIX = FORK_REPOSITORY.replace("/", ":");
const UPSTREAM_REF_PREFIX = UPSTREAM_REPOSITORY.replace("/", ":");
/** The merge agent merges its pull request when this workflow is green on the head. */
const CI_WORKFLOW = "fork-ci.yml";
const RELEASE_PAGE_SIZE = 50;
const COMPARE_PAGE_SIZE = 100;
// A release range or the upstream pending list longer than this is cut and reported as `truncated`.
const COMPARE_MAX_PAGES = 5;
/** The changelog dialog shows this many releases first, so the server loads them ahead. */
const WARM_RELEASE_COUNT = 10;
// The merge agent pull request is looked up in the newest 100 open pull requests.
// Revisit when the fork keeps more than 100 pull requests open.
const PULL_REQUEST_PAGE_SIZE = 100;

export class ForkChangelog extends Context.Service<
  ForkChangelog,
  {
    readonly listReleases: Effect.Effect<ForkReleaseList, ForkChangelogError>;
    readonly releaseChanges: (
      input: ForkReleaseChangesInput,
    ) => Effect.Effect<ForkReleaseChanges, ForkChangelogError>;
    readonly upstreamPending: Effect.Effect<ForkUpstreamPending, ForkChangelogError>;
  }
>()("t3/fork/ForkChangelog") {}

const decodeCompare = Schema.decodeUnknownEffect(Schema.fromJsonString(GitHubCompare));
const decodeReleases = Schema.decodeUnknownEffect(Schema.fromJsonString(GitHubReleases));
const decodeWorkflowRuns = Schema.decodeUnknownEffect(Schema.fromJsonString(GitHubWorkflowRuns));
const decodePullRequests = Schema.decodeUnknownEffect(Schema.fromJsonString(GitHubPullRequests));

/** Keeps a success for `ttl`; a failure is not kept, so the next read asks GitHub again. */
const successFor =
  (ttl: Duration.Input) =>
  (exit: Exit.Exit<unknown, unknown>): Duration.Input =>
    Exit.isSuccess(exit) ? ttl : Duration.zero;

/** @public */
export const make = Effect.gen(function* () {
  const github = yield* GitHubRest.GitHubRest;

  const readJson = <A>(
    operation: string,
    path: string,
    decode: (body: string) => Effect.Effect<A, Schema.SchemaError>,
  ): Effect.Effect<A, ForkChangelogError> =>
    github.rest({ host: HOST, operation: `ForkChangelog.${operation}`, path }).pipe(
      Effect.flatMap((response): Effect.Effect<A, ForkChangelogError | Schema.SchemaError> =>
        response.truncated
          ? Effect.fail(
              new ForkChangelogError({ operation, detail: "GitHub answered with too much data." }),
            )
          : decode(response.body),
      ),
      Effect.mapError((error) =>
        error._tag === "ForkChangelogError"
          ? error
          : new ForkChangelogError({ operation, detail: error.message }),
      ),
    );

  const comparePage = (repository: string, range: string, page: number) =>
    readJson(
      "compare",
      `repos/${repository}/compare/${range}?per_page=${COMPARE_PAGE_SIZE}&page=${page}`,
      decodeCompare,
    );

  /**
   * Every page of a compare, up to the page limit. Commits come oldest first. GitHub computes the
   * compare again for each page, so the pages after the first load in parallel.
   */
  const compare = Effect.fn("ForkChangelog.compare")(function* (repository: string, range: string) {
    const first = yield* comparePage(repository, range, 1);
    const pageCount = Math.min(
      COMPARE_MAX_PAGES,
      Math.ceil(first.total_commits / COMPARE_PAGE_SIZE),
    );
    const rest = yield* Effect.forEach(
      Array.from({ length: Math.max(0, pageCount - 1) }, (_, index) => index + 2),
      (page) => comparePage(repository, range, page),
      { concurrency: "unbounded" },
    );
    const commits = [first, ...rest].flatMap((answer) => answer.commits);
    return {
      commits,
      total: first.total_commits,
      url: first.html_url,
      truncated: commits.length < first.total_commits,
    };
  });

  /** The newest upstream main commit that a fork tag contains. A tag does not move, so neither does it. */
  const upstreamMergeBase = Effect.fn("ForkChangelog.upstreamMergeBase")(function* (tag: string) {
    // One commit per page: only the merge base is read. GitHub still sends the file list.
    const answer = yield* readJson(
      "upstreamMergeBase",
      `repos/${UPSTREAM_REPOSITORY}/compare/main...${FORK_REF_PREFIX}:${tag}?per_page=1`,
      decodeCompare,
    );
    return answer.merge_base_commit.sha;
  });

  const releasesCache = yield* Cache.makeWith(
    (_key: "releases") =>
      readJson(
        "listReleases",
        `repos/${FORK_REPOSITORY}/releases?per_page=${RELEASE_PAGE_SIZE}`,
        decodeReleases,
      ).pipe(Effect.map((releases) => ({ releases: orderForkReleases(releases) }))),
    { capacity: 1, timeToLive: successFor("2 minutes") },
  );
  const listReleases = Cache.get(releasesCache, "releases");

  const readReleaseChanges = Effect.fn("ForkChangelog.loadReleaseChanges")(function* ({
    tag,
    previousTag,
  }: {
    readonly tag: string;
    readonly previousTag: string | null;
  }) {
    if (previousTag === null) {
      return {
        tag,
        previousTag,
        commits: [],
        truncated: false,
        compareUrl: null,
      } satisfies ForkReleaseChanges;
    }
    // Tags come from the release list, so they are safe in a path.
    const [range, mergeBase] = yield* Effect.all(
      [compare(FORK_REPOSITORY, `${previousTag}...${tag}`), upstreamMergeBase(tag)],
      { concurrency: 2 },
    );
    // Limit: in a truncated range the walk misses the upstream commits that only cut commits
    // reach, so some shown upstream commits count as fork commits. The release reports `truncated`.
    const upstream = upstreamCommitsIn(range.commits, mergeBase);
    return {
      tag,
      previousTag,
      commits: markForkCommits(range.commits, (sha) => upstream.has(sha)),
      truncated: range.truncated,
      compareUrl: range.url,
    } satisfies ForkReleaseChanges;
  });
  // The changes of a range between two published tags do not change, so they stay cached.
  const releaseChangesCache = yield* Cache.makeWith(readReleaseChanges, {
    capacity: RELEASE_PAGE_SIZE,
    timeToLive: successFor(Duration.infinity),
  });
  const releaseChanges = Effect.fn("ForkChangelog.releaseChanges")(function* ({
    tag,
  }: ForkReleaseChangesInput) {
    const { releases } = yield* listReleases;
    const index = releases.findIndex((release) => release.tag === tag);
    if (index < 0) {
      return yield* new ForkChangelogError({
        operation: "releaseChanges",
        detail: `No fork release has the tag ${tag}.`,
      });
    }
    const previousTag = releases[index + 1]?.tag ?? null;
    return yield* Cache.get(releaseChangesCache, { tag, previousTag });
  });

  const syncPullRequest = Effect.fn("ForkChangelog.syncPullRequest")(function* () {
    const pulls = yield* readJson(
      "syncPullRequest",
      `repos/${FORK_REPOSITORY}/pulls?state=open&per_page=${PULL_REQUEST_PAGE_SIZE}`,
      decodePullRequests,
    );
    const pull = pulls.find((entry) => entry.title === FORK_SYNC_PULL_REQUEST_TITLE);
    if (pull === undefined) return null;
    const { workflow_runs } = yield* readJson(
      "syncPullRequest",
      `repos/${FORK_REPOSITORY}/actions/workflows/${CI_WORKFLOW}/runs?head_sha=${pull.head.sha}&per_page=1`,
      decodeWorkflowRuns,
    );
    const run = workflow_runs[0];
    return {
      number: pull.number,
      title: pull.title,
      url: pull.html_url,
      draft: pull.draft,
      checks: run === undefined ? null : forkWorkflowState(run.status, run.conclusion),
    } satisfies ForkSyncPullRequest;
  });

  const readUpstreamPending = Effect.gen(function* () {
    const [pending, pullRequest] = yield* Effect.all(
      [compare(FORK_REPOSITORY, `main...${UPSTREAM_REF_PREFIX}:main`), syncPullRequest()],
      { concurrency: 2 },
    );
    return {
      // Fork main lacks every one of these commits, so none is a fork commit.
      commits: markForkCommits(pending.commits, () => true),
      total: pending.total,
      truncated: pending.truncated,
      compareUrl: pending.url,
      syncPullRequest: pullRequest,
    } satisfies ForkUpstreamPending;
  }).pipe(Effect.withSpan("ForkChangelog.upstreamPending"));
  const upstreamPendingCache = yield* Cache.makeWith((_key: "pending") => readUpstreamPending, {
    capacity: 1,
    timeToLive: successFor("1 minute"),
  });

  return ForkChangelog.of({
    listReleases,
    releaseChanges,
    upstreamPending: Cache.get(upstreamPendingCache, "pending"),
  });
});

/** Loads the newest release changes ahead, so the first open of the changelog does not wait. */
const warmReleaseChanges = (changelog: ForkChangelog["Service"]) =>
  changelog.listReleases.pipe(
    Effect.flatMap(({ releases }) =>
      Effect.forEach(
        releases.slice(0, WARM_RELEASE_COUNT),
        (release) => changelog.releaseChanges({ tag: release.tag }),
        { concurrency: 2, discard: true },
      ),
    ),
    Effect.ignore({ log: "Debug" }),
  );

// The GitHub driver builds its own `GitHubRest`, so the fork changelog builds one too. Limit: it
// keeps its own view of the GitHub quota. Revisit if the changelog sends more than its cached reads.
export const layer = Layer.effect(
  ForkChangelog,
  Effect.gen(function* () {
    const changelog = yield* make;
    const backgroundNetwork = yield* BackgroundNetwork.make;
    // A cached range costs nothing, so each round asks GitHub only for the release list and for
    // releases published since the last round. No user action starts it, so the block applies.
    yield* backgroundNetwork.allows("appUpdates").pipe(
      Effect.flatMap((allowed) => (allowed ? warmReleaseChanges(changelog) : Effect.void)),
      Effect.repeat(Schedule.spaced("30 minutes")),
      Effect.forkScoped,
    );
    return changelog;
  }),
).pipe(Layer.provide(GitHubRest.layerWithDependencies));
