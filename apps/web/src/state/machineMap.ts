import { useAtomValue } from "@effect/atom-react";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { createReadableThreadEnvironmentAtoms } from "@t3tools/client-runtime/state/readableThreadEnvironments";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
  createEnvironmentRpcSubscriptionAtomFamily,
} from "@t3tools/client-runtime/state/runtime";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { MachineMapClientState } from "@t3tools/contracts/machineMapClient";
import { WS_METHODS } from "@t3tools/contracts/rpc";

import { connectionAtomRuntime } from "../connection/runtime";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { useEnvironmentQuery } from "./query";

/** Fork: this server's kitshn client state, pushed whole again on each change. */
const machineMapState = createEnvironmentRpcSubscriptionAtomFamily(connectionAtomRuntime, {
  label: "environment-data:machine-map:state",
  tag: WS_METHODS.machineMapSubscribe,
  // The last reader that unmounts ends the stream at once. The server sends the whole state again.
  idleTtlMs: 0,
});

/** MM-411: a save for all environments that the server also publishes. See `saveForAll.ts`. */
export const saveForAllMachines = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:machine-map:save-for-all",
  tag: WS_METHODS.machineMapSaveForAll,
  concurrency: { mode: "serial", key: ({ environmentId }) => environmentId },
});

/** Null without a mounted reader of `environmentId`; the primary always has one. */
export const readMachineMapState = (environmentId: EnvironmentId) =>
  Option.getOrNull(
    AsyncResult.value(appAtomRegistry.get(machineMapState({ environmentId, input: {} }))),
  );

const joinedEnvironments = Atom.family((ids: string) =>
  Atom.make((get) =>
    ids
      .split("\u0000")
      .filter((id) => {
        if (id === "") return false;
        const target = { environmentId: EnvironmentId.make(id), input: {} };
        return Option.getOrNull(AsyncResult.value(get(machineMapState(target))))?.joined === true;
      })
      .join("\u0000"),
  ),
);
/** Which of the environments are on kitshn, as each says itself. */
export const useJoinedEnvironments = (ids: ReadonlyArray<EnvironmentId>) =>
  useAtomValue(joinedEnvironments(ids.join("\u0000"))).split("\u0000");

export function useMachineMapState(environmentId: EnvironmentId | null): {
  readonly state: MachineMapClientState | null;
  readonly error: string | null;
} {
  const query = useEnvironmentQuery(
    environmentId === null ? null : machineMapState({ environmentId, input: {} }),
  );
  return { state: query.data, error: query.error };
}

/** K-1609: this environment and the machines that its kitshn links reach, for the Machines panel. */
export const linkedMachines = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:kitshn:linked-machines",
  tag: WS_METHODS.machineMapReadableEnvironments,
  staleTimeMs: 15_000,
  idleTtlMs: 30_000,
});
const readableThreadEnvironmentAtoms = createReadableThreadEnvironmentAtoms(connectionAtomRuntime);

/** MM-1906: the readable environment ids of each environment in `environmentIds`. */
export function useReadableEnvironmentIdsByEnvironment(
  environmentIds: ReadonlyArray<EnvironmentId>,
): ReadonlyMap<EnvironmentId, ReadonlyArray<EnvironmentId>> {
  return useAtomValue(
    readableThreadEnvironmentAtoms.readableIdsByEnvironment(environmentIds.join("\u0000")),
  );
}
