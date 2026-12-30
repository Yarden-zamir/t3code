import { WS_METHODS } from "@t3tools/contracts/rpc";
import type * as Atom from "effect/reactivity/Atom";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import { createEnvironmentRpcCommand } from "../state/runtime.ts";

/** Fork: a thread whose worktree folder is gone moves to a new branch and resends its run. */
export const recreateWorktreeCommand = <R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) =>
  createEnvironmentRpcCommand(runtime, {
    label: "environment-data:commands:thread:recreate-worktree",
    tag: WS_METHODS.threadRecreateWorktree,
    concurrency: {
      mode: "singleFlight",
      key: ({ environmentId, input }) => JSON.stringify([environmentId, input.threadId]),
    },
  });
