import { fromLenientJson } from "@t3tools/shared/schemaJson";
import {
  persistedAllowsBackgroundNetwork,
  readPersistedServerSettings,
} from "@t3tools/shared/serverSettings";
import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import type * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as DesktopObservability from "../app/DesktopObservability.ts";
import type * as DesktopUpdatePolicy from "./DesktopUpdatePolicy.ts";
import type { InstallAttempts } from "./forkUpdateInstall.ts";

const { logInfo } = DesktopObservability.makeComponentLogger("desktop-updater");
const decodeUpdateMode = Schema.decodeUnknownOption(
  fromLenientJson(Schema.Struct({ forkUpdateMode: Schema.Unknown })),
);

/**
 * Fork: what the server settings file says about a poll for updates. Read it again before each
 * contact, because the settings can change between two of them.
 */
export const makePollSettings = (
  fileSystem: FileSystem.FileSystem,
  environment: DesktopEnvironment.DesktopEnvironment["Service"],
  { backgroundNetworkPolicy: policy }: DesktopUpdatePolicy.UpdatePolicy,
  attempts: InstallAttempts,
) => {
  const settingsFile = Effect.suspend(() =>
    readPersistedServerSettings(fileSystem, environment.serverSettingsPath),
  );
  return {
    /** Pollers are background contact; a check from the user does not pass here. */
    isBlocked: Effect.fn("desktop.updates.fork.isPollBlocked")(function* (poller: string) {
      // A policy with updates off already turns the updater off through DesktopUpdatePolicy.
      if (persistedAllowsBackgroundNetwork(yield* settingsFile, "appUpdates", policy)) return false;
      yield* logInfo("update poll skipped: background network contact is blocked", { poller });
      return true;
    }),
    /**
     * With `forkUpdateMode` "automatic", an offer downloads without a click. As on the server, a
     * policy lock replaces the saved value, and a policy default fills a missing one. With a WSL
     * backend, a click stays necessary.
     */
    isAutomatic: Effect.map(Effect.all([settingsFile, attempts.usesWsl]), ([raw, usesWsl]) => {
      if (usesWsl) return false;
      const managed = policy?.settings?.forkUpdateMode;
      const saved = managed?.locked ? Option.none() : decodeUpdateMode(raw);
      const mode = Option.isSome(saved) ? saved.value.forkUpdateMode : managed?.value;
      return mode === "automatic";
    }),
  };
};
