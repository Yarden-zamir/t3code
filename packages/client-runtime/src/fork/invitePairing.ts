import * as Effect from "effect/Effect";
import type * as Atom from "effect/reactivity/Atom";

import * as ConnectionOnboarding from "../connection/onboarding.ts";
import { createRuntimeCommand } from "../state/runtime.ts";

/**
 * Fork: pairs a machine that a device invite listed. The invite is for the phone and names no
 * machine, so one that somebody switched off stays off. One that was removed comes back, unless
 * somebody removes it while it pairs.
 */
export function createInvitePairingCommand<R, ER>(
  runtime: Atom.AtomRuntime<ConnectionOnboarding.ConnectionOnboarding | R, ER>,
  app: string,
  readRemovedOrigins: () => ReadonlyArray<string>,
) {
  return createRuntimeCommand(runtime, {
    label: `${app}:connection:pair-invited-machine`,
    concurrency: { mode: "singleFlight", key: (pairingUrl: string) => pairingUrl },
    execute: (pairingUrl: string) =>
      ConnectionOnboarding.ConnectionOnboarding.pipe(
        Effect.flatMap((onboarding) =>
          onboarding.registerPairing({
            pairingUrl,
            automatic: { onlyIf: () => !readRemovedOrigins().includes(new URL(pairingUrl).origin) },
          }),
        ),
      ),
  });
}
