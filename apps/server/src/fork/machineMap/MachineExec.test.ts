import { describe, expect, it } from "@effect/vitest";

import { exitCodeOf } from "./MachineExec.ts";

// The text of a failed exec.run: "the command exited with <code>" (kitshn packages/daemon/src/v3/plugins/exec.ts).
describe("exec.run output", () => {
  it("reads the exit code of a failed command, and none from another error", () => {
    expect(exitCodeOf("kitshn: exec.run: the command exited with 2\n")).toBe(2);
    expect(exitCodeOf("kitshn: exec.run: the visitor holds less than control (forbidden).")).toBe(
      null,
    );
  });
});
