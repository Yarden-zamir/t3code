import { type PullRequestCheck, PullRequestComment } from "@t3tools/contracts/pullRequest";
import { ThreadPullRequestWatch } from "@t3tools/contracts/threadPullRequest";
import { assert, describe, it } from "@effect/vitest";
import { evaluatePullRequestWatch as evaluate } from "./pullRequestWatch.ts";

// These cases read the head once or at one moment, so the no-checks notice never comes due.
// Fork: `now` is not the last parameter, because the fork remark filter follows it.
type EvaluateArgs = Parameters<typeof evaluate>;

const evaluatePullRequestWatch = (
  current: EvaluateArgs[0],
  pullRequest: EvaluateArgs[1],
  remarks: EvaluateArgs[2],
) => evaluate(current, pullRequest, remarks, 0);

const STARTED = "2026-10-02T12:00:00.000Z";

const watch = (overrides: Partial<ThreadPullRequestWatch> = {}): ThreadPullRequestWatch => ({
  startedAt: STARTED,
  headSha: null,
  failedChecks: [],
  passed: false,
  passedChecks: [],
  remarksThrough: STARTED,
  remarkIds: [],
  conflicting: false,
  wakes: 0,
  ...overrides,
});

const check = (name: string, status: PullRequestCheck["status"]): PullRequestCheck => ({
  name,
  status,
  description: null,
  url: `https://ci.example/${name}`,
});

type Detail = Parameters<typeof evaluatePullRequestWatch>[1];

const capabilities = (checksAlwaysReport: boolean): Detail["capabilities"] => ({
  diff: true,
  comment: true,
  actions: [],
  mergeMethods: [],
  search: false,
  review: { inlineComment: false, reply: false, resolve: false, verdicts: [] },
  reviewers: { request: false, listCandidates: false },
  checksAlwaysReport,
});

const detail = (overrides: Partial<Detail> = {}): Detail => ({
  capabilities: capabilities(true),
  headSha: "aaaaaaaaaa",
  checks: [check("lint", "success"), check("test", "pending")],
  mergeability: "mergeable",
  viewer: "agent-user",
  author: { login: "agent-user", name: null, avatarUrl: null },
  ...overrides,
});

const remark = (
  login: string,
  createdAt: string,
  body = "Please rename this.",
): PullRequestComment => ({
  id: `${login}-${createdAt}`,
  kind: "review-comment",
  author: { login, name: null, avatarUrl: null },
  body,
  createdAt,
  url: `https://github.com/o/r/pull/1#${login}`,
  path: "src/index.ts",
  reviewState: null,
});

describe("evaluatePullRequestWatch", () => {
  // regression: a bot that edited its summary comment woke the thread once per edit
  it("never wakes again for a bot's edit of a remark it reported", () => {
    const summary = remark("coderabbitai[bot]", "2026-10-10T19:47:18.000Z");
    const reported = evaluatePullRequestWatch(watch(), detail(), [summary]);
    assert.deepEqual(reported.changes, [{ kind: "remarks", remarks: [summary] }]);
    let current = reported.next;
    for (const editedAt of ["2026-10-10T19:55:00.000Z", "2026-10-10T20:05:06.000Z"]) {
      const edit = evaluatePullRequestWatch(current, detail(), [{ ...summary, editedAt }]);
      assert.deepEqual(edit.changes, []);
      current = edit.next;
    }
    const older = remark("coderabbitai", "2026-10-02T11:00:00Z");
    const flagged = {
      ...older,
      author: { login: "coderabbitai", name: null, avatarUrl: null, isBot: true },
    };
    const edited = { ...flagged, editedAt: "2026-10-10T20:04:50.000Z" };
    assert.deepEqual(evaluatePullRequestWatch(watch(), detail(), [edited]).changes, []);
  });
});
