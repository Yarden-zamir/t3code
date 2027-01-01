import type { TerminalSummary } from "@t3tools/contracts/terminal";
import * as Effect from "effect/Effect";
import * as Ref from "effect/Ref";

import type * as TerminalManager from "../terminal/Manager.ts";

export const terminalKeyOf = (terminal: {
  readonly threadId: string;
  readonly terminalId: string;
}) => `${terminal.threadId}\u0000${terminal.terminalId}`;

/** Fork: the newest summary of every terminal, by `terminalKeyOf`. */
export const followTerminalSummaries = Effect.fnUntraced(function* (
  manager: Pick<TerminalManager.TerminalManager["Service"], "subscribeMetadata">,
) {
  const summaries = yield* Ref.make<ReadonlyMap<string, TerminalSummary>>(new Map());
  // The metadata stream starts with a snapshot of every terminal, then sends each change.
  const unsubscribe = yield* manager.subscribeMetadata((event) =>
    Ref.update(summaries, (current) => {
      const next = new Map(current);
      if (event.type === "snapshot") {
        next.clear();
        for (const terminal of event.terminals) next.set(terminalKeyOf(terminal), terminal);
      } else if (event.type === "upsert") {
        next.set(terminalKeyOf(event.terminal), event.terminal);
      } else {
        next.delete(terminalKeyOf(event));
      }
      return next;
    }),
  );
  yield* Effect.addFinalizer(() => Effect.sync(unsubscribe));
  return Ref.get(summaries);
});
