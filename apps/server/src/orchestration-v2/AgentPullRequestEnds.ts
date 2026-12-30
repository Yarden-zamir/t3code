import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Context from "effect/Context";
import * as Layer from "effect/Layer";

import { parentEndsOf } from "../fork/subagentPullRequestWatch.ts";

/** A merge or close command an agent ran, with the pull requests it names. */
export interface AgentPullRequestEnd {
  readonly named: ReadonlySet<number> | "any";
  readonly succeeded: boolean;
  /** Fork: the shell command. `pull_request_merge` ends the watches of subagents itself. */
  readonly command?: string | undefined;
}

/**
 * Each thread's merge and close commands, by item. One stays while it runs and, if it succeeded,
 * until the read at its end is done. That read ends the watch without a wake, so a goal must not
 * pause for the watch meanwhile.
 */
export class AgentPullRequestEnds extends Context.Service<
  AgentPullRequestEnds,
  {
    readonly byThread: Map<ThreadId, Map<string, AgentPullRequestEnd>>;
    readonly ofParent: ReturnType<typeof parentEndsOf>;
  }
>()("t3/orchestration-v2/AgentPullRequestEnds") {}

export const layer = Layer.sync(AgentPullRequestEnds, () => {
  const byThread = new Map<ThreadId, Map<string, AgentPullRequestEnd>>();
  return { byThread, ofParent: parentEndsOf(byThread) };
});

export const endsPullRequest = ({ named }: AgentPullRequestEnd, number: number) =>
  named === "any" || named.has(number);
