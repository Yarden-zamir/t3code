import {
  EnvironmentRegistry,
  RelayConnectionRegistration,
  RelayConnectionTarget,
} from "@t3tools/client-runtime/connection";
import { Persistence } from "@t3tools/client-runtime/platform";
import { createRuntimeCommand } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useAtomValue } from "@effect/atom-react";
import * as Effect from "effect/Effect";
import { useEffect } from "react";

import { appAtomRegistry } from "../rpc/atomRegistry";
import { useAtomCommand } from "../state/use-atom-command";
import { environmentCatalog } from "./catalog";
import { savedConnectionsAtom } from "./forkSavedConnections";
import { connectionAtomRuntime } from "./runtime";

/** The views read the catalog atom, which follows the registry a moment later. */
const untilShown = (environmentIds: ReadonlyArray<EnvironmentId>) =>
  Effect.callback<void>((resume) => {
    const isShown = () => {
      const { entries } = appAtomRegistry.get(environmentCatalog.catalogValueAtom);
      return environmentIds.every((environmentId) => entries.has(environmentId));
    };
    const stop = appAtomRegistry.subscribe(environmentCatalog.catalogValueAtom, () => {
      if (isShown()) resume(Effect.void);
    });
    if (isShown()) resume(Effect.void);
    return Effect.sync(stop);
  });

/** Installs a stored connection as it is. The registration names it, and nothing of it is saved. */
const connectStored = Effect.fn("web.fork.lateConnections.connect")(function* (
  environmentId: EnvironmentId,
  label: string,
) {
  const registry = yield* EnvironmentRegistry.EnvironmentRegistry;
  const target = new RelayConnectionTarget({ environmentId, label });
  return yield* registry.register(new RelayConnectionRegistration({ target }), {
    adopt: yield* registry.relayGeneration,
  });
});

const loadLateConnections = createRuntimeCommand(connectionAtomRuntime, {
  label: "web:fork:load-late-connections",
  concurrency: { mode: "singleFlight", key: () => "late-connections" },
  execute: Effect.fn("web.fork.lateConnections.load")(function* () {
    const storage = yield* Persistence.ConnectionTargetStore;
    const stored = new Map((yield* storage.list).map((target) => [target.environmentId, target]));
    const connected = yield* Effect.filter(stored.values(), ({ environmentId, label }) =>
      connectStored(environmentId, label),
    );
    yield* untilShown(connected.map((target) => target.environmentId));
    appAtomRegistry.set(savedConnectionsAtom, "ready");
  }),
});

/**
 * Fork: connects the saved machines once the Mac keychain answered late. A failure keeps the notice
 * that offers a reload.
 */
export function useLateConnections() {
  const isLate = useAtomValue(savedConnectionsAtom) === "loaded";
  const load = useAtomCommand(loadLateConnections);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the answer of the macOS password window starts it, and no event of this page does
  useEffect(() => {
    if (isLate) void load(undefined);
  }, [isLate, load]);
}
