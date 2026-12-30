import { createSaveForAll, notSharedText } from "@t3tools/client-runtime/fork/saveForAll";
import { AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import { getMessages } from "gt-react-native";

import * as Dialog from "../components/ui/Dialog";
import { connectionAtomRuntime } from "../connection/runtime";
import { appAtomRegistry } from "./atom-registry";
import { machineMapState } from "./forkMachineMap";
import { environmentPresentations } from "./presentation";
import { serverEnvironment } from "./server";
import { readEnvironmentScope } from "./session";

/** Fork, MM-411: see `createSaveForAll`. */
export const forAll = createSaveForAll({
  runtime: connectionAtomRuntime,
  registry: appAtomRegistry,
  presentationsAtom: environmentPresentations.presentationsAtom,
  machineMapState,
  updateSettings: serverEnvironment.updateSettings,
  canWrite: (environmentId) => readEnvironmentScope(environmentId, AuthSettingsWriteScope),
  // The phone has no slider that shares.
  later: (share) => share(),
  show: async (key, isShared) => {
    if (isShared) return;
    const { title, description } = notSharedText(key, await getMessages());
    Dialog.alert(title, description);
  },
});
