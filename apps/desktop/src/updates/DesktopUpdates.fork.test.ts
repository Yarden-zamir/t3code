import { assert, describe, it } from "@effect/vitest";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Deferred from "effect/Deferred";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as TestClock from "effect/testing/TestClock";

import * as DesktopState from "../app/DesktopState.ts";
import * as ElectronUpdater from "../electron/ElectronUpdater.ts";
import * as DesktopUpdatePolicy from "./DesktopUpdatePolicy.ts";
import * as DesktopUpdates from "./DesktopUpdates.ts";
import { flushCallbacks, makeHarness } from "./updatesTestHarness.ts";

describe("DesktopUpdates", () => {
  it.effect("restarts backends when quitAndInstall returns but the app does not quit", () => {
    const harness = makeHarness();

    return Effect.scoped(
      Effect.gen(function* () {
        const desktopState = yield* DesktopState.DesktopState;
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;
        harness.emit("update-downloaded", { version: "1.2.4" });
        yield* flushCallbacks;

        assert.isTrue((yield* updates.install).accepted);
        assert.isTrue(yield* Ref.get(desktopState.quitting));

        yield* TestClock.adjust(Duration.seconds(30));
        assert.isFalse(yield* Ref.get(desktopState.quitting));
        assert.deepEqual(harness.installSteps, [
          "closeSshTunnels",
          "quitAndInstall",
          "startBackend",
        ]);
        assert.isNotNull((yield* updates.getState).message);
      }),
    ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
  });

  it.effect("polls nothing while a managed policy locks the background kinds to blocked", () => {
    const harness = makeHarness({
      serverSettings: "{}",
      policy: {
        ...DesktopUpdatePolicy.unmanagedUpdatePolicy,
        backgroundNetworkPolicy: {
          schemaVersion: 1,
          organization: "Example Corp",
          settings: { backgroundNetworkOverrides: { value: {}, locked: true } },
        },
      },
    });

    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;
        yield* TestClock.adjust("15 seconds");
        yield* TestClock.adjust("1 hour");
        assert.equal(harness.checkCount(), 0);
      }),
    ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
  });

  it.effect("reads a missing update file as no update and keeps an offer", () => {
    const failure = (cause: Error) =>
      new ElectronUpdater.ElectronUpdaterCheckForUpdatesError({ channel: "nightly", cause });
    let cause: Error = Object.assign(new Error("Cannot find latest-mac.yml"), {
      code: "ERR_UPDATER_CHANNEL_FILE_NOT_FOUND",
    });
    const harness = makeHarness({
      // electron-updater emits the error and rejects the check.
      checkForUpdates: Effect.suspend(() => {
        harness.emit("error", cause);
        return Effect.fail(failure(cause));
      }),
    });

    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;
        const missing = (yield* updates.check("test")).state;
        assert.equal(missing.status, "up-to-date");
        assert.isNull(missing.message);
        assert.isFalse(harness.sentStates.some((state) => state.status === "error"));

        harness.emit("update-available", { version: "1.2.4" });
        yield* flushCallbacks;
        const offered = (yield* updates.check("test")).state;
        assert.equal(offered.status, "available");
        assert.equal(offered.availableVersion, "1.2.4");

        harness.emit("update-not-available");
        yield* flushCallbacks;
        cause = new Error("net::ERR_INTERNET_DISCONNECTED");
        assert.equal((yield* updates.check("test")).state.status, "error");
      }),
    ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
  });

  it.effect("keeps the wrong-track hint when the update file is missing", () => {
    const harness = makeHarness({
      appVersion: "1.2.4-nightly.20261227.1",
      savedChannel: "latest",
      checkForUpdates: Effect.fail(
        new ElectronUpdater.ElectronUpdaterCheckForUpdatesError({
          channel: "nightly",
          cause: Object.assign(new Error("Cannot find nightly-mac.yml"), {
            code: "ERR_UPDATER_CHANNEL_FILE_NOT_FOUND",
          }),
        }),
      ),
    });

    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;
        const { state } = yield* updates.check("test");
        assert.deepEqual(state.trackMismatch, { buildChannel: "nightly" });
        assert.isTrue(state.canRetry);
      }),
    ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
  });

  it.effect("leaves no endless check when a track change is withdrawn during it", () => {
    const harness = makeHarness({
      beforeSetUpdateChannel: Effect.void,
      checkForUpdates: Effect.never,
    });

    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;
        const change = yield* Effect.forkChild(updates.setChannel("nightly"));
        yield* flushCallbacks;
        assert.equal((yield* updates.getState).status, "checking");

        yield* Fiber.interrupt(change);
        const state = yield* updates.getState;
        assert.equal(state.status, "idle");
        assert.equal(state.channel, "nightly");
        assert.isFalse(yield* updates.isActionActive);
      }),
    ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
  });

  it.effect("with automatic updates, downloads each version once without a click", () => {
    let version = "1.2.4";
    const harness = makeHarness({
      alwaysOn: false,
      serverSettings: '{"forkUpdateMode":"automatic"}',
      checkForUpdates: Effect.sync(() => harness.emit("update-available", { version })),
      downloadUpdate: Effect.sync(() => harness.emit("update-downloaded", { version })),
    });

    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;
        yield* TestClock.adjust("15 seconds");
        assert.equal((yield* updates.getState).downloadedVersion, "1.2.4");
        yield* TestClock.adjust("2 hours");
        assert.equal(harness.downloadCount(), 1);

        version = "1.2.5";
        yield* TestClock.adjust("1 hour");
        assert.equal((yield* updates.getState).downloadedVersion, "1.2.5");
        assert.equal(harness.downloadCount(), 2);
        assert.equal(harness.quitAndInstalls(), 0);
      }),
    ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
  });

  it.effect.each([
    ['{"forkUpdateMode":"automatic"}', { value: "manual", locked: true }, 0],
    ['{"forkUpdateMode":"manual"}', { value: "automatic", locked: true }, 1],
    ["{}", { value: "automatic", locked: false }, 1],
    ['{"forkUpdateMode":"manual"}', { value: "automatic", locked: false }, 0],
  ] as const)("the settings %s follow the policy %o", ([serverSettings, forkUpdateMode, count]) => {
    const harness = makeHarness({
      alwaysOn: false,
      serverSettings,
      policy: {
        ...DesktopUpdatePolicy.unmanagedUpdatePolicy,
        backgroundNetworkPolicy: {
          schemaVersion: 1,
          organization: "Example Corp",
          settings: { forkUpdateMode },
        },
      },
      checkForUpdates: Effect.sync(() => harness.emit("update-available", { version: "1.2.4" })),
      downloadUpdate: Effect.sync(() => harness.emit("update-downloaded", { version: "1.2.4" })),
    });

    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;
        yield* TestClock.adjust("15 seconds");
        assert.equal(harness.downloadCount(), count);
      }),
    ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
  });

  it.effect.each([
    [false, 1],
    [true, 0],
  ] as const)(
    "before an install without a click, metered %s, gets a lost file back only by the poll rules",
    ([metered, downloads]) => {
      const harness = makeHarness({
        metered,
        alwaysOn: false,
        serverSettings: '{"forkUpdateMode":"automatic"}',
        checkForUpdates: Effect.sync(() => harness.emit("update-available", { version: "1.2.4" })),
        downloadUpdate: Effect.sync(() => harness.emit("update-downloaded", { version: "1.2.4" })),
      });

      return Effect.scoped(
        Effect.gen(function* () {
          const updates = yield* DesktopUpdates.DesktopUpdates;
          yield* updates.configure;
          harness.emit("update-downloaded", { version: "1.2.4", downloadedFile: "/cache/update" });
          yield* flushCallbacks;
          harness.deletedFiles.add("/cache/update");
          yield* updates.checkBeforeInstall(true);
          yield* flushCallbacks;
          assert.equal(harness.checkCount(), 1);
          assert.equal(harness.downloadCount(), downloads);
          assert.equal((yield* updates.getState).downloadedVersion, metered ? null : "1.2.4");
          assert.equal(harness.quitAndInstalls(), 0);
        }),
      ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
    },
  );

  it.effect(
    "remembers a failed install over later checks and a restart, until a newer version",
    () => {
      let version = "1.2.4";
      const options = {
        quitAndInstall: Effect.fail(
          new ElectronUpdater.ElectronUpdaterQuitAndInstallError({
            channel: "nightly",
            isSilent: true,
            isForceRunAfter: true,
            cause: new Error("rejected"),
          }),
        ),
        alwaysOn: false,
        serverSettings: '{"forkUpdateMode":"automatic"}',
        checkForUpdates: Effect.sync(() => harness.emit("update-available", { version })),
        downloadUpdate: Effect.sync(() => harness.emit("update-downloaded", { version })),
      };
      let harness = makeHarness(options);
      const run = <E>(
        test: (updates: DesktopUpdates.DesktopUpdates["Service"]) => Effect.Effect<void, E>,
      ) =>
        Effect.scoped(
          Effect.gen(function* () {
            const updates = yield* DesktopUpdates.DesktopUpdates;
            yield* updates.configure;
            yield* TestClock.adjust("15 seconds");
            yield* test(updates);
          }),
        ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));

      return Effect.gen(function* () {
        yield* run((updates) =>
          Effect.gen(function* () {
            assert.isUndefined((yield* updates.getState).installNeedsClick);
            const failed = yield* updates.installUnattended("1.2.4");
            assert.equal(failed.state.errorContext, "install");
            assert.equal(failed.state.installNeedsClick, "failed");
            yield* TestClock.adjust("2 hours");
            assert.equal((yield* updates.getState).installNeedsClick, "failed");
          }),
        );
        harness = makeHarness({ ...options, files: harness.files });
        yield* run((updates) =>
          Effect.gen(function* () {
            assert.equal((yield* updates.getState).downloadedVersion, "1.2.4");
            assert.equal((yield* updates.getState).installNeedsClick, "failed");
            version = "1.2.5";
            yield* TestClock.adjust("1 hour");
            assert.equal((yield* updates.getState).downloadedVersion, "1.2.5");
            assert.isUndefined((yield* updates.getState).installNeedsClick);
            // A lagging mirror offers the older version again after the newer one failed, too.
            assert.equal(
              (yield* updates.installUnattended("1.2.5")).state.installNeedsClick,
              "failed",
            );
            harness.emit("update-downloaded", { version: "1.2.4" });
            yield* flushCallbacks;
            assert.equal((yield* updates.getState).downloadedVersion, "1.2.4");
            assert.equal((yield* updates.getState).installNeedsClick, "failed");
          }),
        );
      });
    },
  );

  it.effect("an install that nobody clicked never downloads a missing file", () => {
    const harness = makeHarness({
      checkForUpdates: Effect.sync(() => harness.emit("update-available", { version: "1.2.4" })),
      downloadUpdate: Effect.sync(() => harness.emit("update-downloaded", { version: "1.2.4" })),
    });

    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;
        harness.emit("update-downloaded", { version: "1.2.4", downloadedFile: "/cache/update" });
        yield* flushCallbacks;
        harness.deletedFiles.add("/cache/update");
        assert.isFalse((yield* updates.installUnattended("1.2.4")).accepted);
        assert.equal(harness.downloadCount(), 0);
        assert.equal(harness.quitAndInstalls(), 0);
        assert.isUndefined((yield* updates.getState).installNeedsClick);

        harness.deletedFiles.delete("/cache/update");
        // The slow part before it keeps the same download ready.
        assert.deepEqual(yield* updates.checkBeforeInstall(true), { newerVersion: null });
        assert.equal((yield* updates.getState).status, "downloaded");
        assert.equal(harness.downloadCount(), 0);
        assert.isTrue((yield* updates.installUnattended("1.2.4")).accepted);
        assert.equal(harness.quitAndInstalls(), 1);
      }),
    ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
  });

  it.effect("a failed preparation leaves a newer offer alone", () => {
    const harness = makeHarness({
      alwaysOn: false,
      checkForUpdates: Effect.sync(() => harness.emit("update-available", { version: "1.2.4" })),
      prepareInstall: Effect.gen(function* () {
        harness.emit("update-available", { version: "1.2.5" });
        yield* flushCallbacks;
        return yield* new ElectronUpdater.ElectronUpdaterQuitAndInstallError({
          channel: "latest",
          isSilent: true,
          isForceRunAfter: true,
          cause: new Error("replaced"),
        });
      }),
    });

    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;
        harness.emit("update-downloaded", { version: "1.2.4" });
        yield* flushCallbacks;
        assert.deepEqual(yield* updates.checkBeforeInstall(true), { newerVersion: null });
        const state = yield* updates.getState;
        assert.equal(state.status, "available");
        assert.equal(state.availableVersion, "1.2.5");
        assert.isNull(state.errorContext);
      }),
    ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
  });

  it.effect("an install that nobody clicked takes the updater before its note, or refuses", () =>
    Effect.gen(function* () {
      const checking = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      const harness = makeHarness({
        checkForUpdates: Deferred.succeed(checking, undefined).pipe(
          Effect.andThen(Deferred.await(release)),
          Effect.andThen(Effect.sync(() => harness.emit("update-available", { version: "1.2.4" }))),
        ),
      });
      yield* Effect.scoped(
        Effect.gen(function* () {
          const updates = yield* DesktopUpdates.DesktopUpdates;
          yield* updates.configure;
          harness.emit("update-downloaded", { version: "1.2.4" });
          yield* flushCallbacks;
          const admittedAtNote: boolean[] = [];
          const set = harness.files.set.bind(harness.files);
          harness.files.set = (path, contents) => {
            if (path.endsWith("/desktop-update-attempts")) {
              // The marker follows the admission, which blocks every check from then on.
              admittedAtNote.push(harness.updateInProgressMarker() !== undefined);
            }
            return set(path, contents);
          };

          const check = yield* updates.check("poll").pipe(Effect.forkScoped);
          yield* Deferred.await(checking);
          assert.isFalse((yield* updates.installUnattended("1.2.4")).accepted);
          assert.deepEqual(admittedAtNote, []);
          yield* Deferred.succeed(release, undefined);
          yield* Fiber.join(check);
          yield* flushCallbacks;

          assert.isTrue((yield* updates.installUnattended("1.2.4")).accepted);
          assert.deepEqual(admittedAtNote, [true]);
        }),
      ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
    }),
  );

  it.effect("beside a WSL backend, neither downloads nor installs without a click", () => {
    const harness = makeHarness({
      platform: "win32",
      alwaysOn: false,
      savedChannel: "latest",
      wslEnabled: true,
      serverSettings: '{"forkUpdateMode":"automatic"}',
      checkForUpdates: Effect.sync(() => harness.emit("update-available", { version: "1.2.4" })),
      downloadUpdate: Effect.sync(() => harness.emit("update-downloaded", { version: "1.2.4" })),
    });

    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;
        yield* TestClock.adjust("15 seconds");
        assert.equal((yield* updates.getState).availableVersion, "1.2.4");
        assert.equal(harness.downloadCount(), 0);
        assert.isTrue((yield* updates.download).completed);
        assert.equal((yield* updates.getState).installNeedsClick, "wsl");
      }),
    ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
  });

  it.effect("with automatic updates, tries a failed download again only at the next poll", () => {
    const harness = makeHarness({
      alwaysOn: false,
      serverSettings: '{"forkUpdateMode":"automatic"}',
      checkForUpdates: Effect.sync(() => harness.emit("update-available", { version: "1.2.4" })),
      downloadUpdate: Effect.fail(
        new ElectronUpdater.ElectronUpdaterDownloadUpdateError({
          channel: "nightly",
          cause: new Error("net::ERR_FAILED"),
        }),
      ),
    });

    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;
        yield* TestClock.adjust("15 seconds");
        yield* TestClock.adjust("30 minutes");
        assert.equal(harness.downloadCount(), 1);
        for (const downloads of [2, 3, 4]) {
          yield* TestClock.adjust("1 hour");
          assert.equal(harness.downloadCount(), downloads);
        }
        assert.equal((yield* updates.getState).errorContext, "download");
      }),
    ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
  });

  it.effect.each([
    ['{"forkUpdateMode":"automatic","backgroundNetworkOverrides":{}}', 0],
    ['{"forkUpdateMode":"manual"}', 1],
    ["{}", 1],
  ] as const)("downloads nothing by itself with the settings %s", ([serverSettings, checks]) => {
    const harness = makeHarness({
      alwaysOn: false,
      serverSettings,
      checkForUpdates: Effect.sync(() => harness.emit("update-available", { version: "1.2.4" })),
    });

    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;
        yield* TestClock.adjust("15 seconds");
        assert.equal(harness.checkCount(), checks);
        assert.equal(harness.downloadCount(), 0);
      }),
    ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
  });

  it.effect("skips the retry of a failed poll when background contact is blocked meanwhile", () => {
    // The harness reads the settings file at each poll, so a change here is a change on disk.
    let serverSettings = '{"blockBackgroundNetwork":false}';
    const harness = makeHarness({
      get serverSettings() {
        return serverSettings;
      },
      checkForUpdates: Effect.fail(
        new ElectronUpdater.ElectronUpdaterCheckForUpdatesError({
          channel: null,
          cause: new Error("net::ERR_INTERNET_DISCONNECTED"),
        }),
      ),
    });

    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;
        yield* TestClock.adjust("15 seconds");
        assert.equal(harness.checkCount(), 1);

        serverSettings = '{"backgroundNetworkOverrides":{}}';
        yield* TestClock.adjust("2 minutes");
        assert.equal(harness.checkCount(), 1);
      }),
    ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
  });
});

describe("DesktopUpdates", () => {
  it.effect("polls nothing while background network contact is blocked", () => {
    const harness = makeHarness({ serverSettings: '{"backgroundNetworkOverrides":{}}' });

    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;
        yield* TestClock.adjust("15 seconds");
        yield* TestClock.adjust("1 hour");
        assert.equal(harness.checkCount(), 0);
      }),
    ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
  });
});
