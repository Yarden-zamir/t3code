import * as Cause from "effect/Cause";
import * as Schema from "effect/Schema";
import * as SchemaIssue from "effect/SchemaIssue";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { mSource } from "gt-react";
import { describe, expect, it } from "vite-plus/test";

import { partialKeybindingWriteOutcome } from "./forkKeybindingWriteResults";

// What an older server's RPC payload decode reports for a command its schema does not know.
const decodeOlderInput = Schema.decodeUnknownExit(
  Schema.Struct({
    command: Schema.Literals(["workspace.focusNext", "thread.nextUnread"]),
    key: Schema.String,
  }),
);
function olderServerRejection(): string {
  const exit = decodeOlderInput({ command: "commandPalette.threads", key: "mod+t" });
  if (exit._tag !== "Failure") throw new Error("expected the decode to fail");
  const error = Cause.squash(exit.cause) as Schema.SchemaError;
  return SchemaIssue.makeFormatterDefault()(error.issue);
}

const targets = [
  { environmentId: "mac", label: "Mac" },
  { environmentId: "oracle", label: "Oracle VPS" },
  { environmentId: "vps", label: "VPS" },
];
const saved = AsyncResult.success({});
const died = (defect: unknown) => AsyncResult.failure(Cause.die(defect));

describe("partialKeybindingWriteOutcome", () => {
  it("names each older server that rejected the command, without the schema dump", () => {
    const rejection = olderServerRejection();
    expect(rejection).toContain('at ["command"]');
    const outcome = partialKeybindingWriteOutcome(
      "mac",
      targets,
      [saved, died(rejection), died(new Error("Keybindings file is read-only"))],
      mSource,
    );
    expect(outcome).toEqual({
      savedOn: ["Mac"],
      failures: [
        { label: "Oracle VPS", message: null },
        { label: "VPS", message: "Keybindings file is read-only" },
      ],
    });
  });

  it("leaves a write that no server saved to the error toast", () => {
    expect(
      partialKeybindingWriteOutcome("mac", targets.slice(0, 1), [died("boom")], mSource),
    ).toBeNull();
  });

  it("leaves a write the shown environment lost to the error toast, even when another saved it", () => {
    expect(
      partialKeybindingWriteOutcome("mac", targets.slice(0, 2), [died("boom"), saved], mSource),
    ).toBeNull();
  });

  it("counts a write as saved when the only other result was interrupted", () => {
    expect(
      partialKeybindingWriteOutcome(
        "mac",
        targets.slice(0, 2),
        [saved, AsyncResult.failure(Cause.interrupt())],
        mSource,
      ),
    ).toEqual({ savedOn: ["Mac"], failures: [] });
  });
});
