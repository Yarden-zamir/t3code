import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as GitHubAppSignIn from "./GitHubAppSignIn.ts";
import * as GitHubCredentials from "./GitHubCredentials.ts";
import * as GitHubRest from "./GitHubRest.ts";
import * as GitHubQuota from "./GitHubQuota.ts";
import * as SourceControlRateLimit from "@t3tools/source-control-core/server/SourceControlRateLimit";
import * as GitHubIssueTracker from "./GitHubIssueTracker.ts";

const LAST_PAGE = { hasNextPage: false, endCursor: null };
const DETAIL_RESPONSE = {
  data: {
    viewer: { login: "julius" },
    repository: {
      viewerPermission: "TRIAGE",
      planningStatuses: null,
      issue: {
        __typename: "Issue",
        viewerCanSetStatus: true,
        status: null,
        subIssues: {
          nodes: [{ number: 43, title: "Split", url: "https://github.com/acme/web/issues/43" }],
        },
        number: 42,
        title: "Composer loses focus",
        url: "https://github.com/acme/web/issues/42",
        author: null,
        state: "OPEN",
        stateReason: null,
        createdAt: "2026-07-01T00:00:00Z",
        updatedAt: "2026-07-03T00:00:00Z",
        closedAt: null,
        comments: {
          totalCount: 0,
          pageInfo: { hasPreviousPage: false, startCursor: null },
          nodes: [],
        },
        assignees: { pageInfo: LAST_PAGE, nodes: [] },
        labels: { pageInfo: LAST_PAGE, nodes: [] },
        body: "",
        viewerCanUpdate: false,
        viewerCanClose: false,
        viewerCanReopen: true,
        reactionGroups: [],
        closedByPullRequestsReferences: { pageInfo: LAST_PAGE, nodes: [] },
        timelineItems: { nodes: [] },
      },
    },
  },
};

const decodeRequest = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      query: Schema.String,
    }),
  ),
);

function transport(httpClient: HttpClient.HttpClient) {
  return GitHubRest.layer.pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        GitHubQuota.layer,
        SourceControlRateLimit.layer,
        Layer.mock(GitHubCredentials.GitHubCredentials)({
          saved: () => Effect.succeedNone,
          get: (host) =>
            Effect.succeed({
              host,
              token: Redacted.make("test-token"),
              source: "gh" as const,
              fingerprint: "test",
            }),
        }),
        Layer.mock(GitHubAppSignIn.GitHubAppSignIn)({
          enabled: false,
          token: () => Effect.succeedNone,
          invalidate: () => Effect.void,
        }),
        Layer.succeed(HttpClient.HttpClient, httpClient),
      ),
    ),
  );
}

const recordedApi = Effect.fn("recordedApi")(function* () {
  const queries: string[] = [];
  const http = HttpClient.make((request) => {
    if (request.body._tag !== "Uint8Array") return Effect.die("Expected a JSON request.");
    const { query } = decodeRequest(new TextDecoder().decode(request.body.body));
    queries.push(query);
    const body = query.includes("query IssueSearch")
      ? { data: { search: { pageInfo: LAST_PAGE, nodes: [] } } }
      : DETAIL_RESPONSE;
    return Effect.succeed(HttpClientResponse.fromWeb(request, Response.json(body)));
  });
  return { queries, api: yield* GitHubIssueTracker.make.pipe(Effect.provide(transport(http))) };
});

describe("GitHubIssueTracker", () => {
  it.effect("never names issue statuses to an Enterprise server", () =>
    Effect.gen(function* () {
      const { api, queries } = yield* recordedApi();
      const target = { cwd: "/w", host: "ghe.example.com", scope: "acme/web" };
      yield* api.listIssues({
        ...target,
        state: "open",
        involvement: "all",
        sort: "updated",
        limit: 10,
      });
      yield* api.getIssue({ ...target, key: "42" });
      expect(queries).toHaveLength(2);
      for (const query of queries) expect(query).not.toMatch(/status|planningStatuses/i);
    }),
  );

  it.effect("reads an issue on github.com in one GraphQL query", () =>
    Effect.gen(function* () {
      const { api, queries } = yield* recordedApi();
      const target = { cwd: "/w", host: "github.com", scope: "acme/web" };
      const issue = yield* api.getIssue({ ...target, key: "42" });
      expect(issue.children).toEqual([
        {
          key: "43",
          displayKey: "#43",
          title: "Split",
          url: "https://github.com/acme/web/issues/43",
        },
      ]);
      // Each query spends the viewer's shared GraphQL allowance; the sidebar reads every linked issue.
      expect(queries).toHaveLength(1);
    }),
  );
});
