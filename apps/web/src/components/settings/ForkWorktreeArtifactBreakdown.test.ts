import { mSource } from "gt-react";
import { describe, expect, it } from "vite-plus/test";
import type { StorageCleanupReport } from "@t3tools/contracts/settings";
import { forkArtifactReclamationSummary } from "./ForkWorktreeArtifactBreakdown";

const report: StorageCleanupReport = {
  trigger: "manual",
  startedAt: "2026-10-19T00:00:00Z",
  finishedAt: "2026-10-19T00:00:01Z",
  entries: [],
  counts: { removed: 1, kept: 0, failed: 0 },
  omittedCount: 0,
  bytesFreed: 0,
};

describe("artifact reclamation summary", () => {
  it("does not present logical node_modules size or an unknown zero as physical reclamation", () => {
    const summary = forkArtifactReclamationSummary(
      {
        ...report,
        entries: [
          {
            kind: "worktree",
            outcome: "removed",
            reason: "Artifacts removed",
            path: "/checkout",
            projectPath: null,
            threadId: null,
            threadTitle: null,
            bytes: null,
            files: null,
            artifactBreakdown: [
              { folderType: "node_modules", logicalBytes: 6.91 * 1024 ** 3, folders: 1 },
            ],
          },
        ],
      },
      mSource,
    );
    expect(summary).toContain("logical");
    expect(summary).toContain("not measured");
    expect(summary).not.toContain("recovered");
    expect(summary).not.toContain("6.91");
  });
});
