import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";

import { endWatchOf, ownsWatchOf } from "./subagentPullRequestWatch.ts";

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
