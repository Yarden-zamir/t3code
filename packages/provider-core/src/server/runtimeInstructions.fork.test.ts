import { assert, describe, it } from "@effect/vitest";
import { FORK_KITSHN_MACHINE_INSTRUCTIONS } from "./forkKitshnInstructions.ts";
import { buildRuntimeInstructions } from "./runtimeInstructions.ts";

describe("buildRuntimeInstructions", () => {
  it("carries the fork kitshn machine line only while kitshn is registered", () => {
    assert.notInclude(buildRuntimeInstructions({ harness: "Codex" }), "kitshn run");
    assert.notInclude(buildRuntimeInstructions({ harness: "Codex", kitshn: false }), "kitshn run");
    assert.include(
      buildRuntimeInstructions({ harness: "Codex", kitshn: true, pullRequestLinking: false }),
      FORK_KITSHN_MACHINE_INSTRUCTIONS,
    );
  });
});
