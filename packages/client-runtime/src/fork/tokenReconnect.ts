import * as Effect from "effect/Effect";
import type * as Atom from "effect/reactivity/Atom";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";

import * as EnvironmentRegistry from "../connection/registry.ts";
import { createRuntimeCommand } from "../state/runtime.ts";

/** Fork: connects with a changed access token. A machine that somebody switched off stays off. */
export const reconnectWithToken = (environmentId: EnvironmentId) =>
  EnvironmentRegistry.EnvironmentRegistry.pipe(
    Effect.flatMap((registry) => registry.retryNow(environmentId)),
  );

export function createTokenReconnectCommand<R, ER>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry.EnvironmentRegistry | R, ER>,
  app: string,
) {
  return createRuntimeCommand(runtime, {
    label: `${app}:connection:reconnect-with-token`,
    execute: reconnectWithToken,
  });
}
