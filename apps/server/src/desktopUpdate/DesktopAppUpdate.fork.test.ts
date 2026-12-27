import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import type { DesktopUpdateState } from "@t3tools/contracts/ipc";
import type { DesktopUpdateStatusReport } from "@t3tools/contracts/resourceTelemetry";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as ServerConfig from "../config.ts";
import * as DesktopTelemetryReceiver from "../resourceTelemetry/DesktopTelemetryReceiver.ts";
import * as DesktopAppUpdate from "./DesktopAppUpdate.ts";

const report = (
  requestId: string,
  status: DesktopUpdateState["status"],
  outcome?: DesktopUpdateStatusReport["outcome"],
): DesktopUpdateStatusReport => ({
  version: 1,
  type: "desktopUpdateStatus",
  requestId,
  ...(outcome === undefined ? {} : { outcome }),
  state: {
    enabled: true,
    status,
    channel: "nightly",
    currentVersion: "1.2.3",
    hostArch: "arm64",
    appArch: "arm64",
    runningUnderArm64Translation: false,
    availableVersion: "1.2.4",
    downloadedVersion: status === "downloaded" ? "1.2.4" : null,
    releaseNotes: [],
    omittedReleaseCount: 0,
    downloadPercent: 1,
    checkedAt: null,
    message: null,
    errorContext: null,
    canRetry: false,
  },
});

/** Runs an update against an app that sends these reports and then says nothing. */
const startUpdate = Effect.fn("test.start_update")(function* (
  platform: NodeJS.Platform,
  answers: (requestId: string) => ReadonlyArray<DesktopUpdateStatusReport>,
) {
  const reports = yield* Queue.unbounded<DesktopUpdateStatusReport>();
  const cancelled: string[] = [];
  const stages: string[] = [];
  const config = yield* ServerConfig.ServerConfig;
  const service = yield* DesktopAppUpdate.make().pipe(
    Effect.provide(
      Layer.merge(
        DesktopTelemetryReceiver.layerTest({
          requestDesktopUpdate: (requestId) =>
            Queue.offerAll(reports, answers(requestId)).pipe(Effect.asVoid),
          cancelDesktopUpdate: (requestId) => Effect.sync(() => void cancelled.push(requestId)),
          desktopUpdates: Effect.succeed({
            latest: Option.none<DesktopUpdateStatusReport>(),
            changes: Stream.fromQueue(reports),
          }),
        }),
        ServerConfig.layer({ ...config, mode: "desktop", desktopTelemetryControlFd: 5 }),
      ),
    ),
  );
  const run = yield* service
    .run((stage) => Effect.sync(() => void stages.push(stage)))
    .pipe(
      Effect.result,
      Effect.provideService(HostProcess.Platform, platform),
      Effect.forkChild({ startImmediately: true }),
    );
  return { run, cancelled, stages };
});

it.layer(
  Layer.mergeAll(
    NodeCrypto.layer,
    ServerConfig.layerTest(process.cwd(), { prefix: "t3-desktop-app-update-fork-test-" }).pipe(
      Layer.provideMerge(NodeServices.layer),
    ),
  ),
)("desktop app update without an answer", (it) => {
  it.effect.each([
    {
      platform: "darwin",
      reason:
        "The T3 Code app on this Mac does not answer. It may wait for a keychain password there.",
    },
    { platform: "win32", reason: "The T3 Code app on this machine does not answer." },
  ] as const)("fails after a minute on $platform and withdraws it", ({ platform, reason }) =>
    Effect.gen(function* () {
      // A report on another request is no answer to this one.
      const { run, cancelled } = yield* startUpdate(platform, () => [
        report("other-request", "downloading"),
      ]);
      yield* TestClock.adjust("59 seconds");
      expect(run.pollUnsafe()).toBeUndefined();
      yield* TestClock.adjust("1 second");
      expect(yield* Fiber.join(run)).toMatchObject({ failure: { reason } });
      expect(cancelled).toHaveLength(1);
    }),
  );

  it.effect("keeps the 20 minutes once the app answered", () =>
    Effect.gen(function* () {
      const { run } = yield* startUpdate("darwin", (requestId) => [report(requestId, "available")]);
      yield* TestClock.adjust("19 minutes");
      expect(run.pollUnsafe()).toBeUndefined();
      yield* TestClock.adjust("1 minute");
      expect(yield* Fiber.join(run)).toMatchObject({
        failure: { reason: "The desktop app did not finish the update in time." },
      });
    }),
  );

  it.effect("shows an install only when it is prepared, not for the confirmation", () =>
    Effect.gen(function* () {
      const confirmed = yield* startUpdate("darwin", (requestId) => [
        report(requestId, "downloaded"),
        report(requestId, "downloaded"),
      ]);
      yield* TestClock.adjust("2 minutes");
      expect(confirmed.stages).toEqual([]);
      yield* Fiber.interrupt(confirmed.run);

      const prepared = yield* startUpdate("darwin", (requestId) => [
        report(requestId, "downloaded"),
        report(requestId, "downloading"),
        report(requestId, "downloaded", "ready-to-install"),
      ]);
      expect(yield* Fiber.join(prepared.run)).toMatchObject({
        success: { targetVersion: "1.2.4" },
      });
      expect(prepared.stages).toEqual(["downloading", "installing"]);
    }),
  );
});
