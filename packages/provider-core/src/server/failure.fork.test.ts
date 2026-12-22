import { assert, it } from "@effect/vitest";
import { makeProviderFailure } from "./failure.ts";

it("shows Claude's error result, not its exit output, in a start failure", () => {
  const startFailure = (sdkError: object) =>
    makeProviderFailure({
      cause: {
        _tag: "ProviderAdapterTurnStartError",
        cause: { _tag: "ClaudeAgentSdkQueryRunnerError", method: "query", cause: sdkError },
      },
    }).message;
  const resultError = Object.assign(
    new Error(
      "Claude Code returned an error result: No message found with message.uuid of: queued-1.\r\nsecond line",
    ),
    { errorClass: "error_result" },
  );
  assert.equal(
    startFailure(resultError),
    "The provider could not start this turn: Claude Code returned an error result: No message found with message.uuid of: queued-1. Retry the turn; if it keeps failing, check the provider setup and server logs.",
  );
  const tokenResult = Object.assign(
    new Error(`Claude Code returned an error result: Bearer secret-value ${"x".repeat(5000)}`),
    { errorClass: "error_result" },
  );
  assert.notInclude(startFailure(tokenResult), "secret-value");
  assert.isBelow(startFailure(tokenResult).length, 700);
  const exitError = Object.assign(new Error("Claude Code process exited with code 1\nstderr"), {
    errorClass: "process_exited_nonzero",
  });
  assert.equal(
    startFailure(exitError),
    "The provider could not start this turn. Retry the turn; if it keeps failing, check the provider setup and server logs.",
  );
});
