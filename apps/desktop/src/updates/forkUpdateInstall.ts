import type { DesktopUpdateInstallCheck, DesktopUpdateState } from "@t3tools/contracts/ipc";
import { compareSemverVersions } from "@t3tools/shared/semver";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as PubSub from "effect/PubSub";
import * as Ref from "effect/Ref";

import type { ElectronUpdaterCheckForUpdatesError } from "../electron/ElectronUpdater.ts";
import {
  reduceDesktopUpdateStateOnDownloadComplete,
  reduceDesktopUpdateStateOnDownloadLost,
} from "./updateMachine.ts";

/** The newest release has no update file for this platform. */
export const isMissingUpdateFile = (cause: unknown): boolean =>
  cause instanceof Error && "code" in cause && cause.code === "ERR_UPDATER_CHANNEL_FILE_NOT_FOUND";

/**
 * Fork: a release is public before each platform added its app, and some never get one. That is no
 * update for now, and an earlier offer stays. Every other error stays an error.
 */
export const missingFileIsNoUpdate =
  (
    stateRef: Ref.Ref<DesktopUpdateState>,
    setState: (state: DesktopUpdateState) => Effect.Effect<void>,
    noOfferState: (
      state: DesktopUpdateState,
      checkedAt: string,
    ) => Effect.Effect<DesktopUpdateState>,
  ) =>
  (check: Effect.Effect<void, ElectronUpdaterCheckForUpdatesError>) =>
    check.pipe(
      Effect.catchIf(
        (error) => isMissingUpdateFile(error.cause),
        () =>
          Effect.gen(function* () {
            const checkedAt = DateTime.formatIso(yield* DateTime.now);
            const state = yield* Ref.get(stateRef);
            yield* setState(
              state.status === "available" || state.status === "manual"
                ? { ...state, checkedAt }
                : yield* noOfferState(state, checkedAt),
            );
            yield* Effect.logInfo("The newest release has no app for this platform yet.");
          }),
      ),
    );

/** A check that finished this recently is fresh enough for an install. */
const RECENT_CHECK_AGE = Duration.minutes(1);

/**
 * Fork: the version that replaces the downloaded one when a check finds a newer release, or
 * null. The fork releases on every main merge, so a download can be old by the time of the click.
 */
export function resolveNewerUpdateVersion(
  downloadedVersion: string,
  state: DesktopUpdateState,
): string | null {
  const available = state.availableVersion;
  return state.status === "available" &&
    available !== null &&
    compareSemverVersions(available, downloadedVersion) > 0
    ? available
    : null;
}

/**
 * Fork: checks for a newer release before an install of a downloaded update. A check drops the
 * download from the state, but electron-updater keeps the downloaded file until the next
 * download. So the state gets the download back, and it stays installable when the newer
 * download fails.
 */
export const makeCheckBeforeInstall = (updater: {
  readonly getState: Effect.Effect<DesktopUpdateState>;
  readonly updateState: (
    f: (state: DesktopUpdateState) => DesktopUpdateState,
  ) => Effect.Effect<DesktopUpdateState>;
  readonly check: Effect.Effect<boolean>;
  readonly stateChanges: PubSub.PubSub<DesktopUpdateState>;
  readonly checkWait: Duration.Duration;
  readonly downloadedFileMissing: Effect.Effect<boolean>;
  readonly poll: Effect.Effect<void>;
}) => {
  // Without a click, the rules of the hourly poll decide on a download. The caller reads the state
  // after it. An install downloads a missing file by itself and goes on, so drop that one first.
  const automatic = Effect.gen(function* () {
    if (yield* updater.downloadedFileMissing) {
      yield* updater.updateState(reduceDesktopUpdateStateOnDownloadLost);
    }
    yield* updater.poll;
    return { newerVersion: null };
  });
  const clicked: Effect.Effect<DesktopUpdateInstallCheck> = Effect.scoped(
    Effect.gen(function* () {
      // Subscribe first, so the end of a check in flight cannot slip between the read and the wait.
      const changes = yield* PubSub.subscribe(updater.stateChanges);
      const before = yield* updater.getState;
      const downloadedVersion = before.downloadedVersion;
      if (downloadedVersion === null) return { newerVersion: null };

      if (before.status !== "checking") {
        const now = yield* Clock.currentTimeMillis;
        // An unreadable `checkedAt` parses to NaN, which is never recent, so the check runs.
        const checkedAgo = before.checkedAt === null ? NaN : now - Date.parse(before.checkedAt);
        if (!(checkedAgo < Duration.toMillis(RECENT_CHECK_AGE))) yield* updater.check;
      }
      // The updater events that end a check reach the state on their own fiber, after the check
      // returns. So wait until the state leaves "checking", also for a check that ran already.
      if ((yield* updater.getState).status === "checking") {
        yield* PubSub.take(changes).pipe(
          Effect.repeat({ until: (state) => state.status !== "checking" }),
          Effect.timeoutOption(updater.checkWait),
        );
      }

      const after = yield* updater.getState;
      if (after.status === "available" && after.downloadedVersion === null) {
        // No `checkedAt`: the last check found a newer release, so the next install checks again.
        yield* updater.updateState((current) =>
          current.status === "available" && current.downloadedVersion === null
            ? {
                ...reduceDesktopUpdateStateOnDownloadComplete(current, downloadedVersion),
                releaseNotes: before.releaseNotes,
                omittedReleaseCount: before.omittedReleaseCount,
                checkedAt: null,
              }
            : current,
        );
      }
      return { newerVersion: resolveNewerUpdateVersion(downloadedVersion, after) };
    }),
  );
  return Effect.fn("desktop.updates.fork.checkBeforeInstall")(function (isAutomatic?: boolean) {
    return isAutomatic === true ? automatic : clicked;
  });
};
