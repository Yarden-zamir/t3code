import { compactDynamicToolOutput } from "@t3tools/shared/toolOutput";
import { describe, expect, it } from "vite-plus/test";

import { summarizeT3ToolCalls, t3ToolOutcomeLabel } from "./t3ToolSummary.ts";

// Fork: history retention (apps/server/src/fork/ForkToolOutputRetention.ts) replaces an old tool
// output with a note and keeps the outcome fields that compactDynamicToolOutput reads.
const before = {
  structuredContent: { checks: [{ name: "build", rerun: false, reason: "r".repeat(400) }] },
};
const retained = {
  ...compactDynamicToolOutput(before, "mcp__t3-code__ci_rerun"),
  storageRetention: "cleared",
  text: "Output cleared by storage retention.",
};

describe("tool summaries after history retention", () => {
  it("still reports a refused CI re-run as a failure", () => {
    const call = (output: unknown) => ({ input: {}, output, outcome: "completed" as const });
    const original = summarizeT3ToolCalls("ci-rerun", [call(before)]);
    expect(original.failedCount).toBe(1);
    // The full item after retention, and its compact wire form.
    for (const output of [retained, compactDynamicToolOutput(retained, "mcp__t3-code__ci_rerun")]) {
      expect(summarizeT3ToolCalls("ci-rerun", [call(output)])).toEqual(original);
      expect(t3ToolOutcomeLabel("ci-rerun", call(output))).toBe(
        t3ToolOutcomeLabel("ci-rerun", call(before)),
      );
    }
  });

  it("keeps a refused re-run whose text block was too large to compact", () => {
    const call = (output: unknown) => ({ input: {}, output, outcome: "completed" as const });
    const full = {
      content: [
        {
          type: "text",
          text: JSON.stringify({ checks: [{ rerun: false, reason: "x".repeat(17_000) }] }),
        },
      ],
    };
    // What retention writes for it (ForkToolOutputRetention.test.ts asserts the same fields).
    const kept = {
      checks: [{ rerun: false }],
      storageRetention: "cleared",
      text: "Output cleared by storage retention.",
    };
    expect(summarizeT3ToolCalls("ci-rerun", [call(full)]).failedCount).toBe(1);
    expect(summarizeT3ToolCalls("ci-rerun", [call(kept)])).toEqual(
      summarizeT3ToolCalls("ci-rerun", [call(full)]),
    );
  });

  it("still reports a failure when the result was too large to compact", () => {
    // Retention adds isError when compaction lost the checks of a refused re-run.
    const call = {
      input: {},
      output: {
        isError: true,
        storageRetention: "cleared",
        text: "Output cleared by storage retention.",
      },
      outcome: "completed" as const,
    };
    expect(summarizeT3ToolCalls("ci-rerun", [call]).failedCount).toBe(1);
  });
});
