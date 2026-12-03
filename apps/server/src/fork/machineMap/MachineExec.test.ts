import { describe, expect, it } from "@effect/vitest";

import { askIdOf, exitCodeOf } from "./MachineExec.ts";

// The texts of the kitshn 3 CLI: exec.run errors with "the command exited with <code>", and an op
// that waits for an approver prints its /ask link (kitshn packages/kitshn/src/v3/cli.ts).
describe("exec.run output", () => {
  it("reads the exit code of a failed command, and none from another error", () => {
    expect(exitCodeOf("kitshn: exec.run: the command exited with 2\n")).toBe(2);
    expect(exitCodeOf("kitshn: exec.run: the visitor holds less than control (forbidden).")).toBe(
      null,
    );
  });

  it("reads the Ask id of the approval link", () => {
    expect(
      askIdOf(
        "kitshn: exec.run waits for approval. Approve it here: https://kit.example.com/ask/ask-1\n",
      ),
    ).toBe("ask-1");
    expect(askIdOf("kitshn: refused")).toBeNull();
  });
});
