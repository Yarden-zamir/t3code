import * as Effect from "effect/Effect";

import { currentSession } from "../rpc/client.ts";

/**
 * Fork: a command that says when it leaves: after the earlier commands of its thread, and once a
 * session is open. The caller can go on from there, without the answer of the server.
 */
export const withSent =
  <Input, A, E, R>(execute: (input: Input) => Effect.Effect<A, E, R>) =>
  (input: Input & { readonly onSent?: () => void }) =>
    Effect.gen(function* () {
      if (input.onSent !== undefined) {
        yield* currentSession();
        input.onSent();
      }
      return yield* execute(input);
    });
