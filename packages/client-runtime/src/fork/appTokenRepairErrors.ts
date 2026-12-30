import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";

import { PAIRING_REVOKED_MESSAGE } from "../connection/errors.ts";
import { ConnectionBlockedError, type SupervisorConnectionState } from "../connection/model.ts";
import { type Marked, translatableDetail } from "../errors/translatable.ts";
import { isMachineNotice, REPAIRING_MESSAGE } from "./appTokenClient.ts";

/**
 * Fork: why the app token repair (appTokenRepair.ts) cannot reconnect an
 * environment, or null.
 */
export const appTokenRepairErrorAtom = Atom.family((_environmentId: EnvironmentId) =>
  Atom.make<Marked | null>(null).pipe(Atom.keepAlive),
);

/**
 * What keeps the device token of this phone from listing machines, or null. It belongs to the phone
 * and not to a machine, so it holds also while no machine is saved.
 */
export const appTokenProblemAtom = Atom.make<string | null>(null).pipe(Atom.keepAlive);

/** The environments that the app token repair pairs again, from its last portal read. */
export const appTokenEnvironmentIdsAtom = Atom.make<ReadonlyArray<EnvironmentId>>([]).pipe(
  Atom.keepAlive,
);

/** The machines that the list says something about, for Environments: also a connected one. */
export const appTokenNoticesAtom = Atom.make((get) =>
  get(appTokenEnvironmentIdsAtom).flatMap((environmentId) => {
    const message = get(appTokenRepairErrorAtom(environmentId));
    return message !== null && isMachineNotice(message) ? [{ environmentId, message }] : [];
  }),
);

/**
 * The connection state of an environment with the message of the app token repair. An app token
 * environment never shows "Pair again": the repair pairs it by itself.
 */
export function withAppTokenRepair<E>(
  stateAtom: (
    environmentId: EnvironmentId,
  ) => Atom.Atom<AsyncResult.AsyncResult<SupervisorConnectionState, E>>,
) {
  return Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get) => {
      const result = get(stateAtom(environmentId));
      if (!AsyncResult.isSuccess(result)) return result;
      const state = result.value;
      const failure = state.lastFailure;
      if (state.phase === "connected" || failure === null) return result;
      const repairing =
        failure.message === PAIRING_REVOKED_MESSAGE &&
        get(appTokenEnvironmentIdsAtom).includes(environmentId);
      const message =
        get(appTokenRepairErrorAtom(environmentId)) ?? (repairing ? REPAIRING_MESSAGE : null);
      if (message === null || message === failure.message) return result;
      return AsyncResult.success({
        ...state,
        lastFailure: new ConnectionBlockedError({
          reason: failure._tag === "ConnectionBlockedError" ? failure.reason : "authentication",
          ...translatableDetail(message),
          ...(failure.traceId === undefined ? {} : { traceId: failure.traceId }),
        }),
      });
    }),
  );
}
