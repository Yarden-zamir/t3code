import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import { EnvironmentId } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../../config.ts";
import * as ServerEnvironment from "../../environment/ServerEnvironment.ts";
import * as ManagedPolicy from "../../policy/ManagedPolicy.ts";
import * as ServerSettings from "../../serverSettings.ts";
import * as ForkUpdates from "../ForkUpdates.ts";
import * as MachineHost from "../machineMap/MachineHost.ts";
import * as KitshnConnection from "./KitshnConnection.ts";
import { fakeDaemon } from "./KitshnConnection.testkit.ts";
import * as KitshnProvider from "./KitshnProvider.ts";

const layerTest = ServerConfig.layerTest(process.cwd(), { prefix: "kitshn-provider-" }).pipe(
  Layer.provideMerge(NodeServices.layer),
);

describe("KitshnProvider", () => {
  it.live(
    '"Block background network contact" holds kitshn back, and it registers once kitshn is allowed',
    () =>
      Effect.gen(function* () {
        const registered = yield* Deferred.make<void>();
        const daemon = yield* fakeDaemon((line) => {
          if (line.type === "register") Deferred.doneUnsafe(registered, Effect.void);
          return false;
        });
        const config = yield* ServerConfig.ServerConfig;
        // The default of a real install; the test settings layer starts without it.
        const settings = Context.get(
          yield* Layer.build(ServerSettings.layerTest({ blockBackgroundNetwork: true })),
          ServerSettings.ServerSettingsService,
        );
        const context = yield* Layer.build(
          KitshnProvider.layer.pipe(
            Layer.provide(
              Layer.mergeAll(
                KitshnConnection.layer,
                Layer.succeed(ServerSettings.ServerSettingsService, settings),
                ManagedPolicy.layerTest(),
                Layer.succeed(ServerConfig.ServerConfig, { ...config, devUrl: undefined }),
                Layer.mock(ForkUpdates.ForkUpdates)({ available: false }),
                Layer.mock(MachineHost.MachineHost)({
                  supportedCommands: () => [],
                  isDesktopCommand: () => false,
                  supervised: true,
                }),
                Layer.mock(ServerEnvironment.ServerEnvironment)({
                  getEnvironmentId: Effect.succeed(EnvironmentId.make("environment:kitshn")),
                  getDescriptor: Effect.succeed({
                    environmentId: EnvironmentId.make("environment:kitshn"),
                    label: "studio",
                    platform: { os: "linux", arch: "x64" },
                    serverVersion: "1.2.3",
                    capabilities: { repositoryIdentity: false },
                  }),
                }),
              ),
            ),
          ),
        ).pipe(
          Effect.provideService(HostProcess.Platform, "linux"),
          Effect.provideService(HostProcess.HomeDirectory, "/home/owner"),
          Effect.provideService(HostProcess.Environment, { KITSHN_PLUGINS_SOCKET: daemon.path }),
        );
        const provider = Context.get(context, KitshnProvider.KitshnProvider);
        yield* Effect.forkScoped(provider.run);

        const held = yield* provider.connection.pipe(
          Stream.filter((connection) => connection.status === "off"),
          Stream.runHead,
        );
        expect(Option.getOrThrow(held).detail).toBe(
          'turned off by "Block background network contact"',
        );
        expect(daemon.received).toEqual([]);

        yield* settings
          .updateSettings({ backgroundNetworkOverrides: { kitshn: "allow" } })
          .pipe(Effect.orDie);
        yield* Deferred.await(registered);
        expect(daemon.received[0]).toMatchObject({ type: "register", plugin: "t3" });
      }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );
});
