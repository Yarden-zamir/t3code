import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import { endWatchOf, findFamilyWatcher, ownsWatchOf } from "./subagentPullRequestWatch.ts";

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
    expect(endWatchOf(thread("lead", null), ends)).toEqual([merged]);
    const watchers = [thread("lead", null), thread("child", "subagent"), thread("fork", "fork")];
    expect(watchers.filter(ownsWatchOf(ThreadId.make("lead"))).map(({ id }) => id)).toEqual([
      "lead",
      "child",
    ]);
  });
});

describe("findFamilyWatcher", () => {
  const lead = thread("lead", null);
  const [older, newer] = [thread("older", "subagent"), thread("newer", "subagent")];
  const family = [lead, older, newer].map((item) => ({ ...item, deletedAt: null }));
  type Engine = Parameters<typeof findFamilyWatcher>[0];
  const engine = {
    listAppOwnedChildThreadIds: (id: ThreadId) =>
      Effect.succeed(id === lead.id ? [older.id, newer.id] : []),
    getThreadShell: (id: ThreadId) => Effect.succeed(family.find((item) => item.id === id) ?? null),
  } as unknown as Engine;
  const find = (caller: typeof lead, ...watching: string[]) =>
    findFamilyWatcher(engine, caller, (other) => watching.includes(other.id));

  it.effect("finds the lead or another subagent, never the caller itself", () =>
    Effect.gen(function* () {
      expect(yield* find(lead, "lead")).toBeNull();
      expect(yield* find(newer, "newer")).toBeNull();
      expect(yield* find(lead, "older", "newer")).toEqual({
        threadId: newer.id,
        isSubagentOfCaller: true,
      });
      expect(yield* find(newer, "lead")).toEqual({ threadId: lead.id, isSubagentOfCaller: false });
      expect(yield* find(newer, "older")).toEqual({
        threadId: older.id,
        isSubagentOfCaller: false,
      });
    }),
  );
});
