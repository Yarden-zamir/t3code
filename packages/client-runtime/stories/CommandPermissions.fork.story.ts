import {
  AuthOrchestrationOperateScope,
  AuthSourceControlWriteScope,
} from "@t3tools/contracts/auth";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import { describe, it } from "@effect/vitest";

import * as Story from "../testkit/story/Story.ts";

const { Commands } = Story;

describe("command permissions of the fork", () => {
  it.effect("needs the source control grant of the destination to make a worktree", () => {
    const target = Commands.host("target", { label: "Target Host" });
    return Story.make({ name: "permissions-fork-worktrees", hosts: [target] })(
      Commands.connect(target),
      ...[WS_METHODS.threadRecreateWorktree, WS_METHODS.vcsPrepareDraftWorktree].flatMap(
        (method) => [
          Commands.grant(target, [AuthOrchestrationOperateScope]),
          Commands.expectDenied(target, method, {
            requiredPermission: AuthSourceControlWriteScope,
          }),
          Commands.grant(target, [AuthSourceControlWriteScope]),
          Commands.expectAllowed(target, method),
        ],
      ),
    );
  });
});
