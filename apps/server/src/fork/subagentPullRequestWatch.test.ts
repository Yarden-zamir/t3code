import { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  ThreadPullRequestLink,
  ThreadPullRequestWatch,
} from "@t3tools/contracts/threadPullRequest";
import { describe, expect, it } from "@effect/vitest";

import * as Effect from "effect/Effect";

import {
  endWatchOf,
  familyWatcherOf,
  ownsWatchOf,
  parentEndsOf,
} from "./subagentPullRequestWatch.ts";

const thread = (id: string, relationshipToParent: "subagent" | "fork" | null) => ({
  id: ThreadId.make(id),
  lineage: {
    rootThreadId: ThreadId.make("lead"),
    parentThreadId: relationshipToParent === null ? null : ThreadId.make("lead"),
    relationshipToParent,
  },
});
const merged = { named: new Set([7]), succeeded: true };
const ends = new Map([[ThreadId.make("lead"), new Map([["merge", merged]])]]);

describe("a merge by the lead", () => {
  it("ends the watch of its subagent without a wake, and of no other child", () => {
    expect(endWatchOf(thread("child", "subagent"), ends)).toEqual([merged]);
    expect(endWatchOf(thread("fork", "fork"), ends)).toEqual([]);
    // The parent can mean another pull request when it names none.
    const unnamed = new Map([
      [ThreadId.make("lead"), new Map([["merge", { ...merged, named: "any" as const }]])],
    ]);
    expect(endWatchOf(thread("child", "subagent"), unnamed)).toEqual([]);
    expect(endWatchOf(thread("lead", null), unnamed)).toHaveLength(1);
    expect(endWatchOf(thread("lead", null), ends)).toEqual([merged]);
    const watchers = [thread("lead", null), thread("child", "subagent"), thread("fork", "fork")];
    expect(watchers.filter(ownsWatchOf(ThreadId.make("lead"))).map(({ id }) => id)).toEqual([
      "lead",
      "child",
    ]);
  });
});

it.effect("a wait counts the merge of the parent, and its own commands once", () =>
  Effect.gen(function* () {
    const read = (child: ReturnType<typeof thread>, byThread: Map<ThreadId, typeof lead>) =>
      parentEndsOf(byThread)({ getThread: () => Effect.succeed(child as never) }, child.id);
    const lead = new Map([["merge", merged]]);
    const child = thread("child", "subagent");
    expect(yield* read(child, new Map([[ThreadId.make("lead"), lead]]))).toEqual([merged]);
    expect(yield* read(child, new Map([[child.id, lead]]))).toEqual([]);
  }),
);

describe("familyWatcherOf", () => {
  const child = (id: string, parentThreadId: string) => ({
    ...thread(id, "subagent"),
    lineage: { ...thread(id, "subagent").lineage, parentThreadId: ThreadId.make(parentThreadId) },
  });
  const lead = thread("lead", null);
  const [older, newer] = [child("older", "lead"), child("newer", "lead")];
  const nested = child("nested", "older");
  const link = (repository: string, urlRepository = repository): ThreadPullRequestLink => ({
    host: "github.com",
    repository,
    number: 7,
    url: `https://github.com/${urlRepository}/pull/7`,
    source: "agent",
    linkedAt: "2026-08-10T00:00:00.000Z",
    snapshot: null,
    stack: null,
  });
  const watch = {
    startedAt: "2026-08-10T00:00:00.000Z",
    headSha: null,
    failedChecks: [],
    passed: false,
  } as unknown as ThreadPullRequestWatch;
  const watching = (other: ReturnType<typeof thread>, own = link("acme/app")) => ({
    ...other,
    projectId: ProjectId.make("project"),
    settledOverride: null,
    settledAt: null,
    pullRequests: [{ ...own, watch }],
  });
  const target = { host: "github.com", repository: "acme/app", number: 7 };

  it("finds the parent, a sibling or an own subagent, never the caller or a fork", () => {
    const find = (caller: typeof lead, ...others: ReadonlyArray<typeof lead>) =>
      familyWatcherOf(
        caller,
        target,
        undefined,
        others.map((other) => watching(other)),
      );
    expect(find(lead, lead)).toBeNull();
    expect(find(newer, newer)).toBeNull();
    expect(find(lead, thread("fork", "fork"))).toBeNull();
    expect(find(lead, newer)).toEqual({ threadId: newer.id, isSubagentOfCaller: true });
    expect(find(newer, lead)).toEqual({ threadId: lead.id, isSubagentOfCaller: false });
    expect(find(newer, older)).toEqual({ threadId: older.id, isSubagentOfCaller: false });
    // A subagent with a subagent of its own, in both orders.
    expect(find(older, nested)).toEqual({ threadId: nested.id, isSubagentOfCaller: true });
    expect(find(nested, older)).toEqual({ threadId: older.id, isSubagentOfCaller: false });
  });

  it("finds a watch under the old or the new name of a renamed repository", () => {
    const [before, after] = [link("acme/old", "acme/app"), link("acme/app")];
    expect(familyWatcherOf(lead, target, undefined, [watching(newer, before)])).not.toBeNull();
    expect(familyWatcherOf(lead, before, before, [watching(newer, after)])).not.toBeNull();
    expect(familyWatcherOf(lead, target, after, [watching(newer, link("acme/other"))])).toBeNull();
  });
});
