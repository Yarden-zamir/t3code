/** Fork: the machines that this desktop app signs in to again by itself (K-1617), for the UI. */
import { type ConnectionDiagnosis, requestHeaderOrigin } from "@t3tools/client-runtime/connection";
import { useGT } from "gt-react";
import { useSyncExternalStore } from "react";

import type { EnvironmentPresentation } from "../state/environments";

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
  environment: Pick<EnvironmentPresentation, "displayUrl" | "connection"> | null,
): boolean {
  const origins = useSyncExternalStore(subscribe, () => signingIn);
  if (environment?.connection.phase !== "error" || environment.displayUrl === null) return false;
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
