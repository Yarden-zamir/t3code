import { EventId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  IssueOperationError,
  IssueTrackerAccountId,
  IssueTrackerKind,
  type IssueRef,
  type IssueTrackerConnection,
  type IssueTrackerConnectionList,
  type ThreadIssueLink,
} from "@t3tools/contracts/issue";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { OrchestrationV2AppThread } from "@t3tools/contracts/orchestrationV2";
import type { ThreadPullRequestLink } from "@t3tools/contracts/threadPullRequest";
import { assert, describe, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as IssueService from "../issue/IssueService.ts";
import * as IssueTrackerConnections from "../issue/IssueTrackerConnections.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as PullRequestIssueLinkReactor from "./PullRequestIssueLinkReactor.ts";
import * as ThreadIssueService from "./ThreadIssueService.ts";

const JIRA = IssueTrackerKind.make("jira");
const HOST = "qlik-dev.atlassian.net";
const THREAD_ID = ThreadId.make("thread-with-pr");
const PROJECT_ID = ProjectId.make("work-project");
const NOW = DateTime.makeUnsafe("2026-12-01T00:00:00.000Z");

function jiraAccount(scopes: ReadonlyArray<string>, connected = true): IssueTrackerConnection {
  return {
    tracker: JIRA,
    displayName: "Jira",
    host: HOST,
    scopeNoun: "project",
    credential: { label: "API token", helpUrl: null },
    connected,
    account: connected ? "dev" : null,
    detail: null,
    scopes: scopes.map((key) => ({ key, name: key })),
  };
}

const CONNECTIONS: IssueTrackerConnectionList = {
  trackers: [jiraAccount(["QCDI"])],
  accounts: [{ ...jiraAccount(["GONE"], false), accountId: IssueTrackerAccountId.make("second") }],
  bindings: { [PROJECT_ID]: { tracker: JIRA, scope: "QCDI" } },
};

function prLink(
  title: string,
  overrides: Partial<ThreadPullRequestLink> = {},
): ThreadPullRequestLink {
  return {
    host: "github.com",
    repository: "qlik-trial/repository",
    number: 7,
    url: "https://github.com/qlik-trial/repository/pull/7",
    source: "created",
    linkedAt: "2026-12-01T00:00:00.000Z",
    snapshot: {
      state: "open",
      title,
      headBranch: "feature",
      baseBranch: "main",
      isDraft: false,
      updatedAt: null,
      syncedAt: "2026-12-01T00:00:00.000Z",
    },
    stack: null,
    ...overrides,
  };
}

function thread(fields: Partial<OrchestrationV2AppThread> = {}): OrchestrationV2AppThread {
  const instanceId = ProviderInstanceId.make("claude");
  return {
    id: THREAD_ID,
    projectId: PROJECT_ID,
    title: "Work",
    providerInstanceId: instanceId,
    modelSelection: { instanceId, model: "test" },
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    activeProviderThreadId: null,
    lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: THREAD_ID },
    forkedFrom: null,
    createdBy: "user",
    creationSource: "web",
    createdAt: NOW,
    updatedAt: NOW,
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    lastVisitedAt: null,
    deletedAt: null,
    ...fields,
  };
}

const linked = (key: string): ThreadIssueLink => ({
  tracker: JIRA,
  host: HOST,
  scope: "QCDI",
  key,
  projectId: PROJECT_ID,
  url: `https://${HOST}/browse/${key}`,
  displayKey: key,
  title: key,
  source: "manual",
  linkedAt: "2026-12-01T00:00:00.000Z",
});

const synced = (link: ThreadPullRequestLink) => ({
  type: "thread.pull-request-link-updated" as const,
  id: EventId.make(`synced-${link.snapshot?.title}`),
  threadId: THREAD_ID,
  occurredAt: NOW,
  payload: link,
});

const makeFixture = (options: {
  readonly thread: OrchestrationV2AppThread;
  readonly missingKeys?: ReadonlyArray<string>;
}) =>
  Effect.gen(function* () {
    const reads: Array<IssueRef> = [];
    const links: Array<ThreadIssueService.LinkThreadIssueInput> = [];
    const firstLink = yield* Deferred.make<void>();
    const layer = PullRequestIssueLinkReactor.layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          Layer.mock(Orchestrator.OrchestratorV2)({ streamDomainEvents: Stream.never }),
          Layer.mock(ProjectionStore.ProjectionStoreV2)({
            findThread: () => Effect.succeed(options.thread),
            getThreadsWithPullRequests: () =>
              Effect.succeed([
                {
                  id: options.thread.id,
                  projectId: options.thread.projectId,
                  lineage: options.thread.lineage,
                  settledOverride: null,
                  settledAt: null,
                  pullRequests: options.thread.pullRequests ?? [],
                },
              ]),
          }),
          Layer.mock(IssueTrackerConnections.IssueTrackerConnections)({
            list: Effect.succeed(CONNECTIONS),
          }),
          Layer.mock(IssueService.IssueService)({
            linkMetadata: (ref) => {
              reads.push(ref);
              return options.missingKeys?.includes(ref.key)
                ? Effect.fail(
                    new IssueOperationError({
                      operation: "linkMetadata",
                      detail: "Issue not found",
                      reason: "not-found",
                    }),
                  )
                : Effect.succeed({
                    url: `https://${HOST}/browse/${ref.key}`,
                    displayKey: ref.key,
                    title: `Title of ${ref.key}`,
                  });
            },
          }),
          Layer.mock(ThreadIssueService.ThreadIssueService)({
            link: (input) =>
              Effect.sync(() => links.push(input)).pipe(
                Effect.andThen(Deferred.succeed(firstLink, undefined)),
                Effect.as({ alreadyLinked: false }),
              ),
          }),
        ),
      ),
    );
    const reactor = yield* PullRequestIssueLinkReactor.PullRequestIssueLinkReactor.pipe(
      Effect.provide(layer),
    );
    return { reactor, reads, links, firstLink };
  });

describe("PullRequestIssueLinkReactor", () => {
  it("matches only keys whose project a connected account reaches", () => {
    const keys = PullRequestIssueLinkReactor.issueKeysIn(
      "QCDI-9296: keep UTF-8 names, see ABC-12, GONE-3 and qcdi-9296",
    );
    assert.deepEqual(
      keys.map(({ key }) => key),
      ["QCDI-9296", "UTF-8", "ABC-12", "GONE-3"],
    );
    assert.deepEqual(
      PullRequestIssueLinkReactor.pullRequestIssueCandidates(keys, CONNECTIONS).map(
        ({ key, scope }) => ({ key, scope }),
      ),
      [{ key: "QCDI-9296", scope: "QCDI" }],
    );
  });

  it.effect("links a key from a synced title once, and reads nothing for the same title", () =>
    Effect.gen(function* () {
      const { reactor, reads, links } = yield* makeFixture({ thread: thread() });
      const link = prLink("QCDI-9296: keep UTF-8 names");
      yield* reactor.handle(synced(link));
      yield* reactor.handle(synced(link));
      assert.deepEqual(
        reads.map(({ key, projectId }) => ({ key, projectId })),
        [{ key: "QCDI-9296", projectId: PROJECT_ID }],
      );
      assert.deepEqual(
        links.map(({ ref, source, title }) => ({ key: ref.key, source, title })),
        [{ key: "QCDI-9296", source: "pull-request", title: "Title of QCDI-9296" }],
      );
    }),
  );

  it.effect("reads nothing for keys already linked or unlinked by a person", () =>
    Effect.gen(function* () {
      const { reactor, reads, links } = yield* makeFixture({
        thread: thread({
          issues: [linked("QCDI-1")],
          dismissedIssues: [{ tracker: JIRA, host: HOST, scope: "QCDI", key: "QCDI-2" }],
        }),
      });
      yield* reactor.handle(synced(prLink("QCDI-1 and QCDI-2")));
      assert.deepEqual(reads, []);
      assert.deepEqual(links, []);
    }),
  );

  it.effect("skips a key the tracker does not find, and reads it once per title", () =>
    Effect.gen(function* () {
      const { reactor, reads, links } = yield* makeFixture({
        thread: thread(),
        missingKeys: ["QCDI-404"],
      });
      yield* reactor.handle(synced(prLink("QCDI-404: gone")));
      yield* reactor.handle(synced(prLink("QCDI-404: gone")));
      assert.equal(reads.length, 1);
      assert.deepEqual(links, []);
    }),
  );

  it.effect("scans current pull request links at start", () =>
    Effect.gen(function* () {
      const { reactor, links, firstLink } = yield* makeFixture({
        thread: thread({ pullRequests: [prLink("QCDI-77: merged long ago")] }),
      });
      yield* Effect.scoped(reactor.start().pipe(Effect.andThen(Deferred.await(firstLink))));
      assert.deepEqual(
        links.map(({ ref }) => ref.key),
        ["QCDI-77"],
      );
    }),
  );
});
