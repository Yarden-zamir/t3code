/**
 * Fork: waits for the Ask that a kitshn op made. kitshn pushes no answer to a plugin, so T3 reads
 * the Ask with `ask-status` every few seconds until an approver answers or the deadline passes.
 * After an approval the caller sends the same op again, and kitshn runs it (kitshn
 * `docs/v3/architecture.md` §1.4).
 */
import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";

import type { Claim } from "./KitshnCli.ts";
import * as KitshnConnection from "./KitshnConnection.ts";

const ASK_READ_INTERVAL = Duration.seconds(2);

export type AskOutcome =
  | { readonly _tag: "approved" }
  /** The deadline came first: the caller reports the Ask and asks for a new call later. */
  | { readonly _tag: "pending" }
  | { readonly _tag: "closed"; readonly message: string };

export const awaitAsk = Effect.fn("awaitAsk")(function* (input: {
  readonly askId: string;
  /** The subject that made the Ask, which may read it. */
  readonly claim: Claim;
  readonly deadlineMs: number;
}) {
  const kitshn = yield* KitshnConnection.KitshnConnection;
  while (true) {
    const status = yield* kitshn.request({
      type: "ask-status",
      askId: input.askId,
      subject: input.claim.subject,
    });
    if (status.state === "approved") return { _tag: "approved" } satisfies AskOutcome;
    if (status.state !== "pending") {
      return {
        _tag: "closed",
        message: `kitshn closed the Ask ${input.askId}: ${status.state}.`,
      } satisfies AskOutcome;
    }
    const nowMs = yield* Clock.currentTimeMillis;
    if (nowMs + Duration.toMillis(ASK_READ_INTERVAL) >= input.deadlineMs) {
      return { _tag: "pending" } satisfies AskOutcome;
    }
    yield* Effect.sleep(ASK_READ_INTERVAL);
  }
});
