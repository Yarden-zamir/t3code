/** Fork: the machines that this desktop app signs in to again by itself (K-1617), for the UI. */
import { useAtomValue } from "@effect/atom-react";
import {
  type ConnectionDiagnosis,
  isHostCredentialRefusal,
  requestHeaderOrigin,
  type SupervisorConnectionState,
} from "@t3tools/client-runtime/connection";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { useGT } from "gt-react";
import { useSyncExternalStore } from "react";

import { environmentCatalog } from "../connection/catalog";
import { appAtomRegistry } from "../rpc/atomRegistry";
import type { EnvironmentPresentation } from "../state/environments";

const isRefused = (state: SupervisorConnectionState): boolean =>
  state.phase === "blocked" &&
  state.lastFailure !== null &&
  isHostCredentialRefusal(state.lastFailure);

const NOT_REFUSED_ATOM = Atom.make(false);
const refusedAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make((get) => {
    const state = get(environmentCatalog.stateAtom(environmentId));
    return AsyncResult.isSuccess(state) && isRefused(state.value);
  }),
);

/** The machine itself refused this device's session. Other failures do not prove that it answers. */
export const hostRefusesSession = (environmentId: EnvironmentId): boolean =>
  appAtomRegistry.get(refusedAtom(environmentId));

/** The machine refused the clock of this device, so a new pairing would fail the same way. */
export const hostRefusesClock = (environmentId: EnvironmentId): boolean => {
  const state = appAtomRegistry.get(environmentCatalog.stateAtom(environmentId));
  return AsyncResult.isSuccess(state) && state.value.lastFailure?.failureCause === "clock_skew";
};

let signingIn: ReadonlySet<string> = new Set();
const listeners = new Set<() => void>();

/** The origins whose refused session is not final, because `DesktopDeviceMachines` pairs again. */
export function setSigningInOrigins(origins: ReadonlySet<string>): void {
  if (origins.size === signingIn.size && [...origins].every((origin) => signingIn.has(origin))) {
    return;
  }
  signingIn = origins;
  for (const listener of listeners) listener();
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export function useSignsInAgain(
  environment: Pick<EnvironmentPresentation, "environmentId" | "displayUrl"> | null,
): boolean {
  const origins = useSyncExternalStore(subscribe, () => signingIn);
  const refused = useAtomValue(
    environment === null ? NOT_REFUSED_ATOM : refusedAtom(environment.environmentId),
  );
  if (!refused || environment === null || environment.displayUrl === null) return false;
  const origin = requestHeaderOrigin(environment.displayUrl);
  return origin !== null && origins.has(origin);
}

/** `diagnosis`, or that the app signs in again while a refusal is not final. */
export function useSignInDiagnosis(
  environment: EnvironmentPresentation,
  diagnosis: ConnectionDiagnosis | null,
): ConnectionDiagnosis | null {
  const gt = useGT();
  const signsInAgain = useSignsInAgain(environment);
  if (diagnosis === null || !signsInAgain) return diagnosis;
  return {
    ...diagnosis,
    headline: gt`Signing in to ${{ host: environment.label }} again`,
    steps: [gt`Wait a moment. T3 Code retries on its own.`],
  };
}
