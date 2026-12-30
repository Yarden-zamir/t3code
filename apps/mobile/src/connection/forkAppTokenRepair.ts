/** Fork: the app token repair of client-runtime (`fork/appTokenRepair.ts`), with this app's parts. */
import * as AppTokenRepair from "@t3tools/client-runtime/fork/appTokenRepair";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { AppState } from "react-native";

import { appAtomRegistry } from "../state/atom-registry";
import { saveMobilePreferencesInBackground } from "../state/forkSavePreferences";
import { mobilePreferencesAtom } from "../state/preferences";

export { requestAppTokenSync } from "@t3tools/client-runtime/fork/appTokenRepair";

export const layer = AppTokenRepair.layer({
  atomRegistry: appAtomRegistry,
  send: (input, init) => fetch(input, init),
  readState: () => {
    const preferences = appAtomRegistry.get(mobilePreferencesAtom);
    return AsyncResult.isSuccess(preferences) ? preferences.value : {};
  },
  saveState: saveMobilePreferencesInBackground,
  refusalOnMachines: true,
  onForeground: (listener) => {
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") listener();
    });
    return () => subscription.remove();
  },
});
