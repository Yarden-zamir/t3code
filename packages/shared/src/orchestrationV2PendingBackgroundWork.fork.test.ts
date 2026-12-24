import { describe, expect, it } from "vite-plus/test";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { ProviderThreadId } from "@t3tools/contracts/baseSchemas";
import { derivePendingBackgroundWork } from "./orchestrationV2PendingBackgroundWork.ts";

describe("derivePendingBackgroundWork", () => {
  // MCP access checks this instance before a background subagent or awaited command keeps it.
  it("takes a roster subagent's and command's instance from its owning provider thread", () => {
    const owner = ProviderInstanceId.make("claude-owner");
    const tasks = derivePendingBackgroundWork({
      latestRun: { id: "run-1" as never, ordinal: 1, status: "completed" },
      providerThreads: [
        {
          id: ProviderThreadId.make("pt-owner"),
          providerInstanceId: owner,
          pendingBackgroundTasks: [
            {
              taskId: "roster-item",
              kind: "subagent",
              providerInstanceId: ProviderInstanceId.make("other"),
            },
            { taskId: "tests", kind: "command", awaited: true },
          ],
        },
      ],
      turnItems: [],
    });
    expect(tasks).toEqual([
      { taskId: "roster-item", kind: "subagent", providerInstanceId: owner },
      { taskId: "tests", kind: "command", awaited: true, providerInstanceId: owner },
    ]);
  });
});
