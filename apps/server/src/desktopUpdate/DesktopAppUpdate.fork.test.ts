import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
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

const downloading = (requestId: string): DesktopUpdateStatusReport => ({
  version: 1,
  type: "desktopUpdateStatus",
  requestId,
  state: {
    enabled: true,
    status: "downloading",
    channel: "nightly",
    currentVersion: "1.2.3",
    hostArch: "arm64",
    appArch: "arm64",
    runningUnderArm64Translation: false,
    availableVersion: "1.2.4",
    downloadedVersion: null,
    releaseNotes: [],
    omittedReleaseCount: 0,
    downloadPercent: 1,
    checkedAt: null,
    message: null,
    errorContext: null,
    canRetry: false,
  },
});

/** Runs an update against an app that answers with these request ids and then says nothing. */
const startUpdate = Effect.fn("test.start_update")(function* (
  platform: NodeJS.Platform,
  answers: (requestId: string) => ReadonlyArray<string>,
) {
  const reports = yield* Queue.unbounded<DesktopUpdateStatusReport>();
  const cancelled: string[] = [];
  const config = yield* ServerConfig.ServerConfig;
  const service = yield* DesktopAppUpdate.make().pipe(
    Effect.provide(
      Layer.merge(
        DesktopTelemetryReceiver.layerTest({
          requestDesktopUpdate: (requestId) =>
            Queue.offerAll(reports, answers(requestId).map(downloading)).pipe(Effect.asVoid),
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
    .run(() => Effect.void)
    .pipe(
      Effect.flip,
      Effect.provideService(HostProcess.Platform, platform),
      Effect.forkChild({ startImmediately: true }),
    );
  return { run, cancelled };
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
      const { run, cancelled } = yield* startUpdate(platform, () => ["other-request"]);
      yield* TestClock.adjust("59 seconds");
      expect(run.pollUnsafe()).toBeUndefined();
      yield* TestClock.adjust("1 second");
      expect((yield* Fiber.join(run)).reason).toBe(reason);
      expect(cancelled).toHaveLength(1);
    }),
  );

  it.effect("keeps the 20 minutes once the app answered", () =>
    Effect.gen(function* () {
      const { run } = yield* startUpdate("darwin", (requestId) => [requestId]);
      yield* TestClock.adjust("19 minutes");
      expect(run.pollUnsafe()).toBeUndefined();
      yield* TestClock.adjust("1 minute");
      expect((yield* Fiber.join(run)).reason).toBe(
        "The desktop app did not finish the update in time.",
      );
    }),
  );
});
