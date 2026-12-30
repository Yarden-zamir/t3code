/** Fork: what the app token repair of this phone saved (client-runtime `fork/appTokenRepair.ts`). */
import {
  type AppTokenClient,
  type AppTokenState,
  saveEnrollment,
} from "@t3tools/client-runtime/fork/appTokenRepair";
import * as AsyncResult from "effect/reactivity/AsyncResult";

import { appAtomRegistry } from "../state/atom-registry";
import { saveMobilePreferencesInBackground } from "../state/forkSavePreferences";
import { mobilePreferencesAtom } from "../state/preferences";

export const readAppTokenState = (): AppTokenState => {
  const preferences = appAtomRegistry.get(mobilePreferencesAtom);
  return AsyncResult.isSuccess(preferences) ? preferences.value : {};
};

/** Saves the client of an invite that names the machines at `origins`. */
export const saveEnrolledClient = (client: AppTokenClient, origins: ReadonlyArray<string>) =>
  saveEnrollment(
    { readState: readAppTokenState, saveState: saveMobilePreferencesInBackground },
    client,
    origins,
  );
