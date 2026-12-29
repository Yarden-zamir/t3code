import { useAtomValue } from "@effect/atom-react";
import { useEffect } from "react";

import { appAtomRegistry } from "../rpc/atomRegistry";
import { environmentCatalog } from "./catalog";
import { lateEnvironmentIdsAtom, savedConnectionsAtom } from "./forkSavedConnections";
import { connectionAtomRuntime } from "./runtime";

/** Builds the connections again from the late list, as a reload does, but keeps the page. */
function connectAgain(): () => void {
  // Only "ready" allows a pairing. Before the views show a machine, it would pair a second time.
  const finish = () => {
    const ids = appAtomRegistry.get(lateEnvironmentIdsAtom);
    const { entries } = appAtomRegistry.get(environmentCatalog.catalogValueAtom);
    if (ids?.every((id) => entries.has(id))) appAtomRegistry.set(savedConnectionsAtom, "ready");
  };
  const stops = [
    appAtomRegistry.subscribe(lateEnvironmentIdsAtom, finish),
    appAtomRegistry.subscribe(environmentCatalog.catalogValueAtom, finish),
  ];
  // A list that is late again keeps the notice, which offers a reload.
  if (appAtomRegistry.get(lateEnvironmentIdsAtom) === null) {
    appAtomRegistry.refresh(connectionAtomRuntime);
  }
  return () => stops.forEach((stop) => stop());
}

/** Fork: connects the saved machines once the Mac keychain answered late. */
export function useLateConnections() {
  const isLate = useAtomValue(savedConnectionsAtom) === "loaded";
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the answer of the macOS password window starts it, and no event of this page does
  useEffect(() => (isLate ? connectAgain() : undefined), [isLate]);
}
