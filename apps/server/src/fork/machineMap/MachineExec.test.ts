import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import { execRunCall, exitCodeOf } from "./MachineExec.ts";

// The text of a failed exec.run: "the command exited with <code>" (kitshn packages/daemon/src/v3/plugins/exec.ts).
describe("exec.run output", () => {
  it("reads the exit code of a failed command, and none from another error", () => {
    expect(exitCodeOf("kitshn: exec.run: the command exited with 2\n")).toBe(2);
    expect(exitCodeOf("kitshn: exec.run: the visitor holds less than control (forbidden).")).toBe(
      null,
    );
  });
});

describe("exec.run call", () => {
  it.effect(
    "sends a large stdin in the op input on the stdin of kitshn, never in an argument",
    () =>
      Effect.gen(function* () {
        const stdin = "x".repeat(200 * 1024);
        const call = yield* execRunCall({ cardId: "place-b", command: "cat", stdin });
        expect(call.args).toEqual(["op", "exec.run", "--input", "-"]);
        expect(JSON.parse(call.stdin)).toEqual({
          cardId: "place-b",
          argv: ["sh", "-c", "cat"],
          cwd: null,
          env: {},
          stdin,
        });
        // Without a stdin, the op input names none, so the program gets no stdin.
        const bare = yield* execRunCall({ cardId: "place-b", command: "true", stdin: "" });
        expect(JSON.parse(bare.stdin)).not.toHaveProperty("stdin");
      }),
  );
});
