import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import { HttpClient, HttpClientResponse } from "effect/http";
import * as GitHubAppSignIn from "./GitHubAppSignIn.ts";
import * as GitHubCredentials from "./GitHubCredentials.ts";
import * as GitHubRest from "./GitHubRest.ts";
import * as GitHubQuota from "./GitHubQuota.ts";
import * as SourceControlRateLimit from "@t3tools/source-control-core/server/SourceControlRateLimit";
import * as GitHubIssueTracker from "./GitHubIssueTracker.ts";

const page = { hasNextPage: false, endCursor: null };
const detailResponse = (subIssues: ReadonlyArray<object>) => ({
  data: {
    viewer: { login: "julius" },
    repository: {
      viewerPermission: "TRIAGE",
      planningStatuses: null,
      issue: {
        __typename: "Issue",
        viewerCanSetStatus: true,
        status: null,
        subIssues: { nodes: subIssues },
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
        assignees: { pageInfo: page, nodes: [] },
        labels: { pageInfo: page, nodes: [] },
        body: "",
        viewerCanUpdate: false,
        viewerCanClose: false,
        viewerCanReopen: true,
        reactionGroups: [],
        closedByPullRequestsReferences: { pageInfo: page, nodes: [] },
        timelineItems: { nodes: [] },
      },
    },
  },
});

/** A repository GitHub has not given issue statuses yet. */
const NO_STATUSES = {
  data: {
    repository: { planningStatuses: null, issue: { viewerCanSetStatus: true, status: null } },
  },
};

const decodeVariables = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      query: Schema.String,
      variables: Schema.Record(Schema.String, Schema.Unknown),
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

describe("GitHubIssueTracker", () => {
  it.effect("never names issue statuses to an Enterprise server", () =>
    Effect.gen(function* () {
      const queries: string[] = [];
      const http = HttpClient.make((request) => {
        if (request.body._tag !== "Uint8Array") return Effect.die("Expected a JSON request.");
        const { query } = decodeVariables(new TextDecoder().decode(request.body.body));
        queries.push(query);
        const body = query.includes("query IssueSearch")
          ? { data: { search: { pageInfo: page, nodes: [] } } }
          : detailResponse([]);
        return Effect.succeed(
          HttpClientResponse.fromWeb(
            request,
            new Response(JSON.stringify(body), {
              headers: { "content-type": "application/json" },
            }),
          ),
        );
      });
      const api = yield* GitHubIssueTracker.make.pipe(Effect.provide(transport(http)));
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
      const operations: string[] = [];
      const http = HttpClient.make((request) => {
        if (request.body._tag !== "Uint8Array") return Effect.die("Expected a JSON request.");
        const { query } = decodeVariables(new TextDecoder().decode(request.body.body));
        const operation = query.match(/(?:query|mutation)\s+(\w+)/)?.[1] ?? "";
        operations.push(operation);
        const body =
          operation === "IssueStatuses"
            ? NO_STATUSES
            : detailResponse([
                { number: 43, title: "Split", url: "https://github.com/acme/web/issues/43" },
              ]);
        return Effect.succeed(
          HttpClientResponse.fromWeb(
            request,
            new Response(JSON.stringify(body), {
              headers: { "content-type": "application/json" },
            }),
          ),
        );
      });
      const api = yield* GitHubIssueTracker.make.pipe(Effect.provide(transport(http)));
      const issue = yield* api.getIssue({
        cwd: "/w",
        host: "github.com",
        scope: "acme/web",
        key: "42",
      });
      expect(issue.children).toEqual([
        {
          key: "43",
          displayKey: "#43",
          title: "Split",
          url: "https://github.com/acme/web/issues/43",
        },
      ]);
      // Each query spends the viewer's shared GraphQL allowance; the sidebar reads every linked issue.
      expect(operations).toHaveLength(1);
    }),
  );
});
