import type { DesktopUpdateInstallCheck } from "@t3tools/contracts/forkTerminalThreads";
import type { DesktopUpdateState } from "@t3tools/contracts/ipc";
import { compareSemverVersions } from "@t3tools/shared/semver";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import * as PubSub from "effect/PubSub";
import * as Ref from "effect/Ref";

import type * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import type {
  ElectronUpdater,
  ElectronUpdaterCheckForUpdatesError,
} from "../electron/ElectronUpdater.ts";
import type * as DesktopAppSettings from "../settings/DesktopAppSettings.ts";
import {
  reduceDesktopUpdateStateOnDownloadComplete,
  reduceDesktopUpdateStateOnDownloadLost,
  reduceDesktopUpdateStateOnInstallFailure,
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

const QUIT_AND_INSTALL_GRACE = Duration.seconds(30);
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
export const makeInstallSteps = (updater: {
  readonly getState: Effect.Effect<DesktopUpdateState>;
  readonly updateState: (
    f: (state: DesktopUpdateState) => DesktopUpdateState,
  ) => Effect.Effect<DesktopUpdateState>;
  readonly check: Effect.Effect<boolean>;
  readonly stateChanges: PubSub.PubSub<DesktopUpdateState>;
  readonly checkWait: Duration.Duration;
  readonly downloadedFileMissing: Effect.Effect<boolean>;
  readonly poll: Effect.Effect<void>;
  readonly electronUpdater: Pick<ElectronUpdater["Service"], "prepareInstall">;
  readonly attempts: InstallAttempts;
  /** Installs the download that the state holds. It never downloads, and refuses during a check. */
  readonly install: (
    version: string,
  ) => Effect.Effect<{ readonly accepted: boolean; readonly completed: boolean }>;
}) => {
  // Without a click, the rules of the hourly poll decide on a download. The caller reads the state
  // after it. This is also everything slow that Squirrel.Mac allows without a restart, so that the
  // install can follow the last question at once.
  const automatic: Effect.Effect<DesktopUpdateInstallCheck> = Effect.gen(function* () {
    const { downloadedVersion } = yield* updater.getState;
    if (yield* updater.downloadedFileMissing) {
      yield* updater.updateState(reduceDesktopUpdateStateOnDownloadLost);
    }
    yield* updater.poll;
    // Also marks the state again, because the WSL setting can have changed.
    const state = yield* updater.updateState((current) => current);
    if (downloadedVersion === null || state.downloadedVersion !== downloadedVersion) {
      return { newerVersion: null };
    }
    return yield* updater.electronUpdater.prepareInstall.pipe(
      Effect.as({ newerVersion: null }),
      Effect.catch((error) =>
        Effect.gen(function* () {
          // A newer offer can replace the download meanwhile, and this failure says nothing of it.
          const isCurrent = (current: DesktopUpdateState) =>
            current.downloadedVersion === downloadedVersion;
          if (!isCurrent(yield* updater.getState)) return { newerVersion: null };
          yield* updater.attempts.record(downloadedVersion);
          const after = yield* updater.updateState((current) =>
            isCurrent(current)
              ? reduceDesktopUpdateStateOnInstallFailure(current, error.message)
              : current,
          );
          return isCurrent(after)
            ? { newerVersion: null, failed: true as const }
            : { newerVersion: null };
        }),
      ),
    );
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
  const refused = { accepted: false, completed: false };
  const installUnattended = Effect.fn("desktop.updates.fork.installUnattended")(function* (
    version: string,
  ) {
    // Whatever takes time, a check or a missing file, sends the caller back to waiting.
    const result = (yield* updater.downloadedFileMissing)
      ? refused
      : yield* updater.install(version);
    return {
      accepted: result.accepted,
      completed: result.completed,
      state: yield* updater.getState,
    };
  });
  return {
    checkBeforeInstall: Effect.fn("desktop.updates.fork.checkBeforeInstall")(function (
      isAutomatic?: boolean,
    ) {
      return isAutomatic === true ? automatic : clicked;
    }),
    installUnattended,
  };
};

export type InstallSteps = ReturnType<typeof makeInstallSteps>;

const ATTEMPT_FILE = "desktop-update-attempts";
// An attempt that works makes the older ones irrelevant, so only failures in a row count here.
const ATTEMPT_LIMIT = 50;

/**
 * Fork: the versions whose install started. If one of them is offered again, its install failed,
 * and only a click may try it again. The file keeps that over a restart.
 */
export const makeAttempts = Effect.fn("desktop.updates.fork.makeAttempts")(function* (
  fileSystem: FileSystem.FileSystem,
  environment: DesktopEnvironment.DesktopEnvironment["Service"],
  desktopSettings: DesktopAppSettings.DesktopAppSettings["Service"],
) {
  const directory = environment.path.join(environment.baseDir, "runtime");
  const path = environment.path.join(directory, ATTEMPT_FILE);
  const attempted = yield* Ref.make<ReadonlyArray<string>>(
    yield* fileSystem.readFileString(path).pipe(
      Effect.map((text) => text.split("\n").filter((version) => version !== "")),
      Effect.orElseSucceed(() => []),
    ),
  );
  /** The backends of a WSL distro have their own settings and work, which nothing here asks. */
  const usesWsl = Effect.map(
    desktopSettings.get,
    (settings) =>
      environment.platform === "win32" && (settings.wslBackendEnabled || settings.wslOnly),
  );
  return {
    usesWsl,
    /**
     * `isRequired` stops the install when the file cannot hold the version: a failing version could
     * restart the app again and again.
     */
    record: (version: string, isRequired = false) =>
      Ref.updateAndGet(attempted, (versions) =>
        [version, ...versions.filter((other) => other !== version)].slice(0, ATTEMPT_LIMIT),
      ).pipe(
        Effect.tap(() => fileSystem.makeDirectory(directory, { recursive: true })),
        Effect.flatMap((versions) => fileSystem.writeFileString(path, versions.join("\n"))),
        isRequired ? Effect.orDie : Effect.ignore,
      ),
    /** Adds `installNeedsClick` to each state that `write` gets. */
    marking:
      <A>(write: (state: DesktopUpdateState) => Effect.Effect<A>) =>
      ({ installNeedsClick: _, ...state }: DesktopUpdateState) =>
        Effect.flatMap(Effect.all([Ref.get(attempted), usesWsl]), ([versions, wsl]) => {
          if (wsl) return write({ ...state, installNeedsClick: "wsl" });
          const failed =
            state.downloadedVersion !== null && versions.includes(state.downloadedVersion);
          return write(failed ? { ...state, installNeedsClick: "failed" } : state);
        }),
  };
});
export type InstallAttempts = Effect.Success<ReturnType<typeof makeAttempts>>;

/** Squirrel.Mac can reject the build without an error. The app then runs on without backends. */
export const recoverWithoutQuit = (
  recover: (message: string) => Effect.Effect<void>,
  log: (message: string) => Effect.Effect<void>,
) => {
  const message = "The app did not restart to install the update. The server runs again.";
  return Effect.sleep(QUIT_AND_INSTALL_GRACE).pipe(
    Effect.andThen(recover(message)),
    Effect.andThen(log(message)),
    Effect.forkDetach,
  );
};
