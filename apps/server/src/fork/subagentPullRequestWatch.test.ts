import { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2AppThread } from "@t3tools/contracts/orchestrationV2";
import type {
  ThreadPullRequestLink,
  ThreadPullRequestWatch,
} from "@t3tools/contracts/threadPullRequest";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import type { ProjectionThreadPullRequests } from "../orchestration-v2/ProjectionStore.ts";
import { familyWatcherOf, withoutWatchedLeads } from "./subagentPullRequestWatch.ts";

const thread = (id: string, relationshipToParent: "subagent" | "fork" | null, parent = "lead") => ({
  id: ThreadId.make(id),
  archivedAt: null,
  settledAt: null,
  settledOverride: null,
  lineage: {
    rootThreadId: ThreadId.make("lead"),
    parentThreadId: relationshipToParent === null ? null : ThreadId.make(parent),
    relationshipToParent,
  },
});
type TestThread = ReturnType<typeof thread>;
const lead = thread("lead", null);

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

describe("familyWatcherOf", () => {
  const [older, newer] = [thread("older", "subagent"), thread("newer", "subagent")];
  const nested = thread("nested", "subagent", "older");
  const cousin = thread("cousin", "subagent", "newer");
  const fork = thread("fork", "fork");
  const all = [lead, older, newer, nested, cousin, fork];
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

describe("withoutWatchedLeads", () => {
  const siblings = ["a", "b", "c"].map((id) => thread(id, "subagent"));
  const alone = thread("alone", null);
  const watching = siblings.map((sibling) => ({
    ...sibling,
    projectId: ProjectId.make("project"),
    settledOverride: null,
    settledAt: null,
    pullRequests: [
      {
        ...link("acme/app"),
        watch: { startedAt: "2026-08-10T00:00:00.000Z" } as ThreadPullRequestWatch,
      },
    ],
  }));
  const counted = () => {
    const reads: Array<string> = [];
    const base = store([lead, alone, ...siblings], watching);
    const read = <A, E>(name: string, effect: Effect.Effect<A, E>) =>
      Effect.andThen(
        Effect.sync(() => reads.push(name)),
        effect,
      );
    return {
      reads,
      projections: {
        findThread: (id: ThreadId) => read(id, base.findThread(id)),
        getThreadsWithPullRequests: () => read("watchers", base.getThreadsWithPullRequests()),
        listAppOwnedChildThreadIds: (id: ThreadId) =>
          read(
            `below ${id}`,
            Effect.succeed(id === lead.id ? siblings.map((sibling) => sibling.id) : []),
          ),
      },
    };
  };

  it.effect("reads a lead once, and only what is below a single thread", () =>
    Effect.gen(function* () {
      const all = counted();
      expect(yield* withoutWatchedLeads(all.projections)([lead, alone])).toEqual([alone]);
      expect(all.reads).toEqual(["watchers", "lead"]);
      // One of a thousand siblings costs the same.
      const leaf = counted();
      expect(yield* withoutWatchedLeads(leaf.projections)([siblings[0]!])).toEqual([siblings[0]]);
      expect(leaf.reads).toEqual(["below a"]);
      const held = counted();
      expect(yield* withoutWatchedLeads(held.projections)([lead])).toEqual([]);
      expect(held.reads).toEqual(["below lead", "watchers", "lead"]);
    }),
  );
});
