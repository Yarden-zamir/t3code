import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import type {
  IssueTrackerCredential,
  StandaloneIssueTrackerApi,
} from "@t3tools/source-control-core/server/IssueTracker";
import * as IssueTrackerHost from "@t3tools/source-control-core/server/IssueTrackerHost";
import * as JiraApi from "./JiraApi.ts";
import * as JiraIssueTracker from "./JiraIssueTracker.ts";

const STORED: IssueTrackerCredential = {
  token: "tok_stored",
  fields: { site: "acme", email: "julius@acme.test" },
};

const user = (accountId: string, displayName: string) => ({
  accountId,
  displayName,
  emailAddress: `${displayName.toLowerCase()}@acme.test`,
  avatarUrls: { "48x48": `https://avatars.test/${accountId}` },
});

const THEO = user("acc_theo", "Theo");

interface Seen {
  readonly method: string;
  readonly url: string;
  readonly path: string;
  readonly query: URLSearchParams;
  readonly authorization: string | undefined;
  readonly body: unknown;
}

/** Answers each request by `METHOD /path`, the way the site would. */
function fakeJira(
  answers: Record<string, (seen: Seen) => unknown>,
  stored: IssueTrackerCredential | null = STORED,
) {
  const requests: Seen[] = [];
  const http = Layer.succeed(
    HttpClient.HttpClient,
    HttpClient.make((request) =>
      Effect.sync(() => {
        const url = new URL(request.url);
        for (const [key, value] of request.urlParams.params) {
          if (typeof value === "string") url.searchParams.append(key, value);
        }
        const body = request.body;
        const seen: Seen = {
          method: request.method,
          url: url.origin,
          path: url.pathname,
          query: url.searchParams,
          authorization: request.headers.authorization,
          body: body._tag === "Uint8Array" ? JSON.parse(new TextDecoder().decode(body.body)) : null,
        };
        requests.push(seen);
        const answer = answers[`${seen.method} ${seen.path}`];
        const answered = answer?.(seen);
        const response =
          answered instanceof Response
            ? answered
            : answer === undefined
              ? Response.json({ errorMessages: [`No answer for ${seen.path}`] }, { status: 400 })
              : answered === undefined
                ? new Response(null, { status: 204 })
                : Response.json(answered);
        return HttpClientResponse.fromWeb(request, response);
      }),
    ),
  );
  const host = Layer.succeed(
    IssueTrackerHost.IssueTrackerHost,
    IssueTrackerHost.IssueTrackerHost.of({
      credentials: { get: () => Effect.succeed(Option.fromNullishOr(stored)) },
    }),
  );
  // Every write this tracker declares is implemented; the type says so for the calls below.
  const tracker = JiraIssueTracker.make.pipe(
    Effect.map(
      (api) =>
        api as StandaloneIssueTrackerApi &
          Required<Pick<StandaloneIssueTrackerApi, "create" | "comment" | "update" | "setState">>,
    ),
    Effect.provide(JiraApi.layer.pipe(Layer.provide(Layer.merge(http, host)))),
  );
  return { tracker, requests };
}

const target = { cwd: "/w/web", host: "atlassian.net", scope: "ENG" };

const listInput = {
  ...target,
  state: "open",
  involvement: "all",
  viewer: "Julius",
  limit: 30,
  sort: "updated",
} as const;

describe("JiraIssueTracker", () => {
  it.effect("refuses a filter field Jira does not offer", () =>
    Effect.gen(function* () {
      const { tracker, requests } = fakeJira({});
      const api = yield* tracker;
      const error = yield* api
        .listIssues({ ...listInput, filters: { milestone: ["v1"] } })
        .pipe(Effect.flip);
      expect(error.detail).toBe('Jira has no "milestone" filter.');
      expect(requests).toHaveLength(0);
    }),
  );

  it.effect("offers components, recent sprints and issue types as candidates", () =>
    Effect.gen(function* () {
      const { tracker } = fakeJira({
        "GET /rest/api/3/label": () => ({ values: [] }),
        "GET /rest/api/3/user/assignable/search": ({ query }) =>
          query.get("startAt") === "0" ? [THEO] : [],
        "GET /rest/api/3/project/ENG/components": () => [
          { id: "10001", name: "API" },
          { id: "10002", name: " " },
        ],
        "GET /rest/api/3/field": () => [
          { id: "summary" },
          { id: "customfield_10020", schema: { custom: "com.pyxis.greenhopper.jira:gh-sprint" } },
        ],
        "POST /rest/api/3/search/jql": ({ body }) => {
          expect(body).toMatchObject({
            jql: 'project = "ENG" AND sprint is not EMPTY ORDER BY updated DESC',
            fields: ["customfield_10020"],
          });
          return {
            issues: [
              { fields: { customfield_10020: [{ id: 7, name: "Sprint 7", state: "closed" }] } },
              {
                fields: {
                  customfield_10020: [
                    { id: 7, name: "Sprint 7", state: "closed" },
                    { id: 8, name: "Sprint 8", state: "active" },
                  ],
                },
              },
            ],
          };
        },
        "GET /rest/api/3/issue/createmeta/ENG/issuetypes": () => ({
          issueTypes: [
            { id: "5", name: "Sub-task", subtask: true },
            { id: "1", name: "Bug" },
          ],
        }),
      });
      const api = yield* tracker;
      const candidates = yield* api.listCandidates!(target);
      expect(candidates.issueTypes).toEqual(["Bug"]);
      // An open sprint leads, then closed ones from the most recently updated issue.
      expect(candidates.filters).toEqual([
        { id: "component", name: "Component", values: [{ id: "10001", name: "API" }] },
        {
          id: "sprint",
          name: "Sprint",
          values: [
            { id: "openSprints()", name: "Open sprints" },
            { id: "8", name: "Sprint 8" },
            { id: "7", name: "Sprint 7" },
          ],
        },
      ]);
    }),
  );

  it.effect("tells which watched issues changed, counting a changed child for its parent", () =>
    Effect.gen(function* () {
      let more = false;
      const { tracker } = fakeJira({
        "POST /rest/api/3/search/jql": ({ body }) => {
          expect(body).toMatchObject({
            jql: "(key in (ENG-1, ENG-2, ENG-3) OR parent in (ENG-1, ENG-2, ENG-3)) AND updated >= -5m",
            fields: ["parent"],
          });
          return {
            issues: [
              { key: "ENG-1", fields: {} },
              { key: "ENG-9", fields: { parent: { key: "ENG-3" } } },
            ],
            ...(more ? { nextPageToken: "next" } : {}),
          };
        },
      });
      const api = yield* tracker;
      const input = { ...target, keys: ["ENG-1", "eng-2", "ENG-3"], minutes: 4.5 };
      expect(yield* api.changedWithin!(input)).toEqual(["ENG-1", "ENG-3"]);
      // A capped page cannot rule any issue out.
      more = true;
      expect(yield* api.changedWithin!(input)).toEqual(["ENG-1", "ENG-2", "ENG-3"]);
    }),
  );

  it.effect("names a link from the summary alone, without the detail's reads", () =>
    Effect.gen(function* () {
      const { tracker, requests } = fakeJira({
        "GET /rest/api/3/issue/ENG-7": ({ query }) => {
          expect(query.get("fields")).toBe("summary");
          return { key: "ENG-7", fields: { summary: "Fix checkout" } };
        },
      });
      const api = yield* tracker;
      const link = yield* api.getIssueLink!({ ...target, key: "eng-7" });
      expect(link).toEqual({
        title: "Fix checkout",
        displayKey: "ENG-7",
        url: "https://acme.atlassian.net/browse/ENG-7",
      });
      expect(requests).toHaveLength(1);
    }),
  );
});
