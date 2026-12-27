import { assert, describe, it } from "@effect/vitest";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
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
