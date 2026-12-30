import { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2AppThread } from "@t3tools/contracts/orchestrationV2";
import type {
  ThreadPullRequestLink,
  ThreadPullRequestWatch,
} from "@t3tools/contracts/threadPullRequest";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import type { ProjectionThreadPullRequests } from "../orchestration-v2/ProjectionStore.ts";
import { endsWatch, familyWatcherOf, parentEndsOf } from "./subagentPullRequestWatch.ts";

const thread = (id: string, relationshipToParent: "subagent" | "fork" | null, parent = "lead") => ({
  id: ThreadId.make(id),
  lineage: {
    rootThreadId: ThreadId.make("lead"),
    parentThreadId: relationshipToParent === null ? null : ThreadId.make(parent),
    relationshipToParent,
  },
});
type TestThread = ReturnType<typeof thread>;
const lead = thread("lead", null);
const merged = { named: new Set([7]), succeeded: true };

/** The two reads of the store that the watch rules use. */
const store = (
  threads: ReadonlyArray<TestThread>,
  watchers: ReadonlyArray<ProjectionThreadPullRequests> = [],
) => ({
  findThread: (id: ThreadId) =>
    Effect.succeed(
      (threads.find((candidate) => candidate.id === id) ??
        null) as unknown as OrchestrationV2AppThread | null,
    ),
  getThreadsWithPullRequests: () => Effect.succeed(watchers),
});

it("a merge by a lead ends the watch of its subagent without a wake only when it is sure", () => {
  const ends = endsWatch(ThreadId.make("child"));
  expect(ends(lead.id, merged)).toBe(true);
  // The lead can mean another pull request when it names none. Its end reads again.
  expect(ends(lead.id, { named: "any", succeeded: false })).toBe(true);
  expect(ends(lead.id, { named: "any", succeeded: true })).toBe(false);
  expect(ends(ThreadId.make("child"), { named: "any", succeeded: true })).toBe(true);
  // The tool ended the watch itself, so this is an equal number in another repository.
  expect(ends(lead.id, { ...merged, byTool: true })).toBe(false);
});

it.effect("a wait counts the merge of each lead, and its own commands once", () =>
  Effect.gen(function* () {
    const [child, nested] = [thread("child", "subagent"), thread("nested", "subagent", "child")];
    const read = (id: ThreadId, owner: ThreadId, named: Set<number> | "any" = merged.named) =>
      parentEndsOf(new Map([[owner, new Map([["merge", { ...merged, named }]])]]))(
        store([lead, child, nested]),
        id,
      );
    expect(yield* read(child.id, lead.id)).toEqual([merged]);
    expect(yield* read(nested.id, lead.id)).toEqual([merged]);
    expect(yield* read(child.id, child.id)).toEqual([]);
    expect(yield* read(child.id, lead.id, "any")).toEqual([]);
  }),
);

describe("familyWatcherOf", () => {
  const [older, newer] = [thread("older", "subagent"), thread("newer", "subagent")];
  const nested = thread("nested", "subagent", "older");
  const cousin = thread("cousin", "subagent", "newer");
  const fork = thread("fork", "fork");
  const all = [lead, older, newer, nested, cousin, fork];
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
  const watching = (other: TestThread, own = link("acme/app")) => ({
    ...other,
    projectId: ProjectId.make("project"),
    settledOverride: null,
    settledAt: null,
    pullRequests: [{ ...own, watch }],
  });
  const target = { host: "github.com", repository: "acme/app", number: 7 };

  const find = (
    caller: TestThread,
    watcher: ProjectionThreadPullRequests,
    linked?: ThreadPullRequestLink,
    asked: Pick<ThreadPullRequestLink, "host" | "repository" | "number"> = target,
  ) => familyWatcherOf(store(all, [watcher]), caller, asked, linked);

  it.effect.each([
    [lead, lead, null],
    [newer, newer, null],
    [lead, fork, null],
    [lead, newer, true],
    [newer, lead, false],
    [newer, older, false],
    [older, nested, true],
    [nested, older, false],
    // Below a subagent, at any depth.
    [lead, nested, true],
    [nested, lead, false],
    [nested, cousin, false],
  ] as const)("$0.id asks while $1.id watches", ([caller, watcher, isSubagentOfCaller]) =>
    Effect.gen(function* () {
      expect(yield* find(caller, watching(watcher))).toEqual(
        isSubagentOfCaller === null ? null : { threadId: watcher.id, isSubagentOfCaller },
      );
    }),
  );

  it.effect("finds a watch under the old or the new name of a renamed repository", () =>
    Effect.gen(function* () {
      const [before, after] = [link("acme/old", "acme/app"), link("acme/app")];
      expect(yield* find(lead, watching(newer, before))).not.toBeNull();
      expect(yield* find(lead, watching(newer, after), before, before)).not.toBeNull();
      expect(yield* find(lead, watching(newer, link("acme/other")), after)).toBeNull();
    }),
  );
});
