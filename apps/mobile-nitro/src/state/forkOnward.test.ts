import * as Cause from "effect/Cause";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { describe, expect, it } from "vite-plus/test";

import { reportSend, sendOnward } from "./forkOnward.ts";

/** A send of `threadKey` whose server answers when the test says so. */
function start(threadKey: string, log: string[]) {
  const server = Promise.withResolvers<void>();
  let report: ReturnType<typeof reportSend> | undefined;
  const done = sendOnward(
    {
      threadKey,
      left: () => log.push(`${threadKey} left`),
      failed: () => log.push(`${threadKey} failed`),
    },
    () => {
      report = reportSend(threadKey, () => log.push(`${threadKey} sent`));
      return server.promise;
    },
  );
  return { report: report!, answer: server.resolve, done };
}
const failure = AsyncResult.failure(Cause.fail(new Error("offline")));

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
    expect(log).toEqual(["a sent", "a left", "a failed"]);
    late.answer();
    await late.done;
  });

  it("leaves a normal send in its thread", () => {
    const log: string[] = [];
    reportSend("a", () => log.push("sent")).sent?.();
    expect(log).toEqual(["sent"]);
  });
});
