import { EnvironmentRpcUnavailableError } from "@t3tools/client-runtime/rpc";
import * as Cause from "effect/Cause";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { describe, expect, it } from "vite-plus/test";

import { reportSend, sendOnward, sendProblem } from "./forkOnward.ts";

/** A send of `threadKey` whose server answers when the test says so. */
function start(threadKey: string, log: string[], message = threadKey) {
  const server = Promise.withResolvers<void>();
  let report: ReturnType<typeof reportSend> | undefined;
  const done = sendOnward(
    threadKey,
    {
      left: () => log.push(`${message} left`),
      failed: (problem) => log.push(`${message} ${problem}`),
    },
    () => {
      report = reportSend(threadKey, () => log.push(`${message} sent`));
      return server.promise;
    },
  );
  return { report: report!, answer: server.resolve, done };
}
const failure = AsyncResult.failure(Cause.fail(new Error("offline")));

describe("sendProblem", () => {
  it.each([
    ["a refusal", failure, "refused"],
    [
      "a lost answer",
      AsyncResult.failure(
        Cause.fail(
          new EnvironmentRpcUnavailableError({
            environmentId: "mac",
            message: "No answer",
            outcomeUnknown: true,
          }),
        ),
      ),
      "unconfirmed",
    ],
    ["a send that was cut off", AsyncResult.failure(Cause.interrupt()), "unconfirmed"],
    ["a send that arrived", AsyncResult.success(1), null],
    ["a send that never started", null, null],
  ] as const)("%s", (_name, result, expected) => {
    expect(sendProblem(result as never)).toBe(expected);
  });
});

describe("a send that goes on", () => {
  it("goes on as the message leaves, also while another server still answers", async () => {
    const log: string[] = [];
    const a = start("a", log);
    a.report.sent?.();
    const b = start("b", log);
    b.report.sent?.();
    expect(log).toEqual(["a sent", "a left", "b sent", "b left"]);
    a.answer();
    b.answer();
    await Promise.all([a.done, b.done]);
  });

  it("tells about a failure only after the message left", async () => {
    const log: string[] = [];
    const early = start("a", log);
    early.report.ended(failure);
    early.answer();
    await early.done;
    expect(log).toEqual([]);
    const late = start("a", log);
    late.report.sent?.();
    late.report.ended(failure);
    expect(log).toEqual(["a sent", "a left", "a refused"]);
    late.answer();
    await late.done;
  });

  it("sends again from the same thread before the server answered", async () => {
    const log: string[] = [];
    const first = start("a", log, "first");
    first.report.sent?.();
    const second = start("a", log, "second");
    second.report.sent?.();
    first.report.ended(failure);
    expect(log).toEqual([
      "first sent",
      "first left",
      "second sent",
      "second left",
      "first refused",
    ]);
    // A normal send meanwhile has nothing of either.
    reportSend("a", () => log.push("normal sent")).sent?.();
    expect(log.at(-1)).toBe("normal sent");
    first.answer();
    second.answer();
    await Promise.all([first.done, second.done]);
  });

  it("forgets a send that the composer refused", async () => {
    const log: string[] = [];
    const next = { left: () => log.push("left"), failed: () => log.push("failed") };
    await sendOnward("a", next, async () => {});
    reportSend("a", () => log.push("sent")).sent?.();
    expect(log).toEqual(["sent"]);
  });

  it("leaves a normal send in its thread", () => {
    const log: string[] = [];
    reportSend("a", () => log.push("sent")).sent?.();
    expect(log).toEqual(["sent"]);
  });
});
