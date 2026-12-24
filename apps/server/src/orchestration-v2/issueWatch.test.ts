import type { IssueComment, IssueDetail, ThreadIssueWatch } from "@t3tools/contracts/issue";
import { assert, describe, it } from "@effect/vitest";

import { evaluateIssueWatch } from "./issueWatch.ts";

const STARTED = "2026-10-02T12:00:00.000Z";
const LATER = "2026-10-02T13:00:00.000Z";

type Detail = Parameters<typeof evaluateIssueWatch>[1];

const open = { category: "open", name: "To Do" } as const;
const actor = (login: string) => ({ login, name: null, avatarUrl: null });
const comment = (id: string, createdAt: string): IssueComment => ({
  id,
  author: actor("reviewer"),
  body: `comment ${id}`,
  createdAt,
  url: null,
});
const child = (key: string) => ({
  key,
  displayKey: key,
  title: `Child ${key}`,
  url: `https://jira.example.com/browse/${key}`,
});

const detail = (overrides: Partial<IssueDetail> = {}): Detail => ({
  state: open,
  assignees: [actor("ada")],
  comments: [comment("1", "2026-10-02T11:00:00.000Z")],
  children: [child("OPS-2")],
  ...overrides,
});

/** A watch whose first read saw `detail()`. */
const watched = (): ThreadIssueWatch => {
  const watch = { startedAt: STARTED, seen: null };
  return { startedAt: STARTED, seen: evaluateIssueWatch(watch, detail()).seen };
};

describe("evaluateIssueWatch", () => {
  it("records the first read without news, except comments since the watch started", () => {
    const first = evaluateIssueWatch({ startedAt: STARTED, seen: null }, detail());
    assert.deepEqual(first.changes, []);
    const commented = evaluateIssueWatch(
      { startedAt: STARTED, seen: null },
      detail({ comments: [comment("2", LATER)] }),
    );
    assert.deepEqual(
      commented.changes.map((change) => change.kind),
      ["comments"],
    );
  });

  it.each([
    ["status", detail({ state: { category: "open", name: "In Progress" } }), ["status"], false],
    ["close", detail({ state: { category: "closed", name: "Done" } }), ["closed"], true],
    ["assignee", detail({ assignees: [actor("grace")] }), ["assignees"], false],
    [
      "comment",
      detail({ comments: [comment("2", LATER), comment("1", "2026-10-02T11:00:00.000Z")] }),
      ["comments"],
      false,
    ],
    ["child issue", detail({ children: [child("OPS-3"), child("OPS-2")] }), ["children"], false],
    // A failed children read is not every child being new, nor every child gone.
    ["unread children", detail({ children: undefined }), [], false],
    ["unread comments", detail({ comments: [], commentsUnavailable: true }), [], false],
  ] as const)("tells a %s change", (_, next, kinds, ended) => {
    const report = evaluateIssueWatch(watched(), next);
    assert.deepEqual(
      report.changes.map((change) => change.kind),
      [...kinds],
    );
    assert.strictEqual(report.ended, ended);
  });

  it("tells a reopen, and tells each comment once", () => {
    const closed = detail({ state: { category: "closed", name: "Done" } });
    const watch = {
      startedAt: STARTED,
      seen: evaluateIssueWatch({ startedAt: STARTED, seen: null }, closed).seen,
    };
    const reopened = detail({ comments: [comment("2", LATER)] });
    const report = evaluateIssueWatch(watch, reopened);
    assert.deepEqual(
      report.changes.map((change) => change.kind),
      ["reopened", "comments"],
    );
    const again = evaluateIssueWatch({ startedAt: STARTED, seen: report.seen }, reopened);
    assert.deepEqual(again.changes, []);
  });
});
