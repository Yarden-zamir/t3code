import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import * as KitshnConnection from "./KitshnConnection.ts";

/**
 * Fork: every start, resume and compaction reads whether a kitshn daemon is registered now. A path
 * without the flag would drop the kitshn line, and the changed instructions can reload the session.
 * It changes `runtime` itself, whose `providerSession` is a getter that a copy would freeze.
 */
export const withKitshnFlag = (
  runtime: ProviderAdapter.ProviderAdapterSessionRuntime,
  connection: Option.Option<KitshnConnection.KitshnConnection["Service"]>,
): ProviderAdapter.ProviderAdapterSessionRuntime => {
  const registered = Option.isNone(connection)
    ? Effect.succeed(false)
    : connection.value.current.pipe(Effect.map((live) => live !== null));
  const flagged =
    <Input, A, E>(run: (input: Input) => Effect.Effect<A, E>) =>
    (input: Input) =>
      Effect.flatMap(registered, (kitshn) => run({ ...input, kitshn }));
  return Object.assign(runtime, {
    startTurn: flagged(runtime.startTurn),
    ...(runtime.resumeTurn && { resumeTurn: flagged(runtime.resumeTurn) }),
    ...(runtime.compactThread && { compactThread: flagged(runtime.compactThread) }),
  });
};

export const kitshnConnectionOption = Effect.serviceOption(KitshnConnection.KitshnConnection);
