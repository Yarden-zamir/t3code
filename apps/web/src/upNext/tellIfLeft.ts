import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import type * as Cause from "effect/Cause";

/** Runs as the message leaves. `failed` hears about a send that fails later, also without a view. */
export interface OnSent {
  (): void;
  failed: (threadRef: ScopedThreadRef, cause: Cause.Cause<unknown>) => void;
}

/**
 * Fork: tells a send about its own failure. `state/threads` loads this file, so it imports nothing
 * of the app: a loop from here through the shortcuts back to that module blocks tests that mock one.
 */
export const tellIfLeft = <A, E, R>(
  target: {
    readonly environmentId: ScopedThreadRef["environmentId"];
    readonly input: { readonly threadId: ThreadId; readonly onSent?: () => void };
  },
  send: Effect.Effect<A, E, R>,
): Effect.Effect<A, E, R> =>
  send.pipe(
    Effect.tapCause((cause) =>
      Effect.sync(() => {
        const { environmentId, input } = target;
        const onSent = input.onSent as Partial<OnSent> | undefined;
        onSent?.failed?.({ environmentId, threadId: input.threadId }, cause);
      }),
    ),
  );
