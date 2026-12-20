import { DEFAULT_SERVER_SETTINGS, type StorageCleanupReport } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  hasToolOutputRetentionRules,
  supportsToolOutputRetention,
  toolOutputRetentionSummary,
} from "./forkHistoryRetention";

const environment = (toolOutputRetention: boolean | undefined, truncate: number | null) => ({
  serverConfig: {
    environment: {
      capabilities: toolOutputRetention === undefined ? {} : { toolOutputRetention },
    },
    settings: {
      ...DEFAULT_SERVER_SETTINGS,
      toolOutputTruncateAfterDays: truncate,
      toolOutputClearAfterDays: null,
    },
  },
});

const report = (toolOutputs?: StorageCleanupReport["toolOutputs"]): StorageCleanupReport => ({
  trigger: "manual",
  startedAt: "2026-12-20T00:00:00.000Z",
  finishedAt: "2026-12-20T00:00:01.000Z",
  entries: [],
  counts: { removed: 0, kept: 0, failed: 0 },
  omittedCount: 0,
  bytesFreed: 0,
  ...(toolOutputs === undefined ? {} : { toolOutputs }),
});

describe("fork history retention", () => {
  it("hides the tool output rows unless every selected server supports them", () => {
    expect(supportsToolOutputRetention([environment(true, 14)])).toBe(true);
    // An upstream server omits the capability and would ignore the ages.
    expect(supportsToolOutputRetention([environment(true, 14), environment(undefined, 14)])).toBe(
      false,
    );
    expect(supportsToolOutputRetention([{ serverConfig: null }])).toBe(false);
    expect(supportsToolOutputRetention([])).toBe(false);
  });

  it("enables Delete now only for a supporting server with an age set", () => {
    expect(hasToolOutputRetentionRules(environment(true, 14))).toBe(true);
    expect(hasToolOutputRetentionRules(environment(true, null))).toBe(false);
    expect(hasToolOutputRetentionRules(environment(undefined, 14))).toBe(false);
    expect(hasToolOutputRetentionRules(null)).toBe(false);
  });

  it("summarizes what a run changed", () => {
    expect(toolOutputRetentionSummary(report())).toBe("");
    expect(toolOutputRetentionSummary(report({ truncated: 0, cleared: 0, bytesRemoved: 0 }))).toBe(
      "",
    );
    expect(
      toolOutputRetentionSummary(report({ truncated: 3, cleared: 1, bytesRemoved: 2048 })),
    ).toBe(" Tool output: 3 shortened, 1 cleared, 2.00 KB removed from the database.");
    expect(
      toolOutputRetentionSummary(
        report({ truncated: 0, cleared: 0, bytesRemoved: 0, failure: "database is locked" }),
      ),
    ).toBe(" Tool output retention failed: database is locked");
  });
});
