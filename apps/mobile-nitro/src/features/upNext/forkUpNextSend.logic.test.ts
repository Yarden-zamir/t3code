import { describe, expect, it } from "vite-plus/test";

import { answerStep, guardAfterChange, guardOnOpen } from "./forkUpNextSend.logic.ts";

describe("the guard of a draft", () => {
  const cameBack = { content: "text", cameBack: true };

  it("keeps a draft that came back when the user opens its thread by hand or with the button", () => {
    expect(guardOnOpen(cameBack, "text", false)).toEqual(cameBack);
    const passed = guardOnOpen(cameBack, "text", true);
    expect(passed).toEqual(cameBack);
    expect(guardOnOpen(passed, "text", false)).toEqual(cameBack);
  });

  it("guards any other draft only when the button opened its thread", () => {
    const passed = guardOnOpen(undefined, "text", true);
    expect(passed).toEqual({ content: "text", cameBack: false });
    expect(guardOnOpen(passed, "text", false)).toBe(undefined);
    // Another text came since.
    expect(guardOnOpen(cameBack, "new text", false)).toBe(undefined);
  });

  it("ends with the first change", () => {
    expect(guardAfterChange(cameBack, "text")).toBe(cameBack);
    const changed = guardAfterChange(cameBack, "text!");
    expect(changed).toBe(undefined);
    expect(guardAfterChange(changed, "text")).toBe(undefined);
  });
});

describe("answerStep", () => {
  const complete = {
    canResume: true,
    isTouched: true,
    isComplete: true,
    isResponding: false,
    permission: "granted" as const,
  };
  it.each([
    ["a complete answer", {}, "send"],
    ["nothing picked", { isTouched: false }, "pass"],
    ["a part of the answers", { isComplete: false }, "pass"],
    ["an answer on its way", { isResponding: true }, "stay"],
    ["a machine that did not say yet what is allowed", { permission: "unknown" as const }, "stay"],
    [
      "nothing picked on such a machine",
      { permission: "unknown" as const, isTouched: false },
      "pass",
    ],
    ["a phone that may only read", { permission: "denied" as const }, "pass"],
    ["a question whose run is gone", { canResume: false }, "pass"],
  ])("%s", (_name, more, expected) => {
    expect(answerStep({ ...complete, ...more })).toBe(expected);
  });
});
