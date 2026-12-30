import * as Effect from "effect/Effect";

/**
 * Fork: a command that says when it starts, after the earlier commands of its thread. The caller can
 * go on from there, without the answer of the server.
 */
export const withSent =
  <Input, A, E, R>(execute: (input: Input) => Effect.Effect<A, E, R>) =>
  (input: Input & { readonly onSent?: () => void }) =>
    Effect.suspend(() => {
      input.onSent?.();
      return execute(input);
    });
