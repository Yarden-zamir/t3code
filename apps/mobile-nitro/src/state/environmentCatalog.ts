import { withAppTokenRepair } from "@t3tools/client-runtime/fork/appTokenRepairErrors";
import { createEnvironmentCatalogAtoms } from "@t3tools/client-runtime/state/connections";

import { connectionAtomRuntime } from "../connection/runtime.ts";

const catalog = createEnvironmentCatalogAtoms(connectionAtomRuntime);

/** Fork: a state also says why the app token repair cannot reconnect an environment. */
export const environmentCatalog = {
  ...catalog,
  stateAtom: withAppTokenRepair(catalog.stateAtom),
};
