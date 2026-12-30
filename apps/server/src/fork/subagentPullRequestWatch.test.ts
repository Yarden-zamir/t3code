import { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2AppThread } from "@t3tools/contracts/orchestrationV2";
import type {
  ThreadPullRequestLink,
  ThreadPullRequestWatch,
} from "@t3tools/contracts/threadPullRequest";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import type { ProjectionThreadPullRequests } from "../orchestration-v2/ProjectionStore.ts";
import { changeRequestsClosedBy } from "../sourceControl/sourceControlDefinitions.ts";
import {
  endsWatch,
  familyWatcherOf,
  parentEndsOf,
  withoutWatchedLeads,
} from "./subagentPullRequestWatch.ts";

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

describe("endsWatch", () => {
  const named = new Set([7]);

  it("counts any command of the thread itself, and a running one of a lead", () => {
    const ends = (end: Parameters<typeof endsWatch>[0], own: boolean) =>
      endsWatch(end, link("acme/app"), own);
    expect(ends({ named: "any", succeeded: true }, true)).toBe(true);
    expect(ends({ named: "any", succeeded: false }, false)).toBe(true);
    // The tool ended the exact watch itself, so this is an equal number of another repository.
    expect(ends({ named, succeeded: true }, false)).toBe(false);
    expect(ends({ named: new Set([8]), succeeded: true }, true)).toBe(false);
  });

  it.each([
    ["gh pr merge 7 -R acme/app --squash", true],
    ["gh pr merge 7 --repo=github.com/Acme/App", true],
    ["gh pr merge https://github.com/acme/app/pull/7 --squash", true],
    [`/bin/zsh -lc "cd x && gh pr merge 7 -R acme/app"`, true],
    ["gh pr merge 7 --squash", false],
    ["gh pr merge 7 -R acme/other", false],
    ["gh pr merge 7 -R acme/other && gh pr view 7 -R acme/app", false],
    ["gh pr merge 7 --subject acme/app", false],
    ["gh pr merge 8 -R acme/app", false],
  ])("'%s' of a lead is sure: %s", (command, sure) => {
    const closed = changeRequestsClosedBy(command);
    expect(endsWatch({ named: closed, succeeded: true, command }, link("acme/app"), false)).toBe(
      sure,
    );
  });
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
        listLiveNestedThreads: (id: ThreadId) =>
          read(
            "family",
            Effect.succeed(
              id === lead.id
                ? siblings.map((sibling) => ({ threadId: sibling.id, parentThreadId: lead.id }))
                : [],
            ),
          ),
      },
    };
  };

  it.effect("reads a lead once, and only the family of a single thread", () =>
    Effect.gen(function* () {
      const all = counted();
      expect(yield* withoutWatchedLeads(all.projections)([lead, alone])).toEqual([alone]);
      expect(all.reads).toEqual(["watchers", "lead"]);
      const one = counted();
      expect(yield* withoutWatchedLeads(one.projections)([alone])).toEqual([alone]);
      expect(one.reads).toEqual(["family"]);
      const held = counted();
      expect(yield* withoutWatchedLeads(held.projections)([lead])).toEqual([]);
      expect(held.reads).toEqual(["family", "watchers", "lead"]);
    }),
  );
});
