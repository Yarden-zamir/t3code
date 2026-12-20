import { assert, it } from "@effect/vitest";
import { EnvironmentId, type ServerConfig } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as ServerSettings from "../serverSettings.ts";
import { environmentLabelUpdates } from "./forkWs.ts";
import * as KitshnProvider from "./kitshn/KitshnProvider.ts";

const KITSHN_NAME = "Mac";

// The label rule of `withKitshnMachineLabel`: an environment name wins over the kitshn name.
const layer = Layer.mergeAll(
  // A provider that never reconnects: only settings change the label here.
  Layer.succeed(
    KitshnProvider.KitshnProvider,
    KitshnProvider.KitshnProvider.of({
      run: Effect.void,
      state: Stream.never,
      linkSocket: Effect.succeed(null),
      connection: Stream.never,
      setSharedSettings: () => Effect.void,
    }),
  ),
  Layer.effect(
    ServerEnvironment.ServerEnvironment,
    Effect.gen(function* () {
      const settings = yield* ServerSettings.ServerSettingsService;
      return ServerEnvironment.ServerEnvironment.of({
        getEnvironmentId: Effect.succeed(EnvironmentId.make("environment:fork-ws")),
        getDescriptor: settings.getSettings.pipe(
          Effect.orDie,
          Effect.map(({ environmentName }) => ({
            environmentId: EnvironmentId.make("environment:fork-ws"),
            label: environmentName === "" ? KITSHN_NAME : environmentName,
            labelFromKitshn: environmentName === "",
            platform: { os: "darwin" as const, arch: "arm64" as const },
            serverVersion: "1.2.3",
            capabilities: { repositoryIdentity: false },
          })),
        ),
      });
    }),
  ),
).pipe(
  Layer.provideMerge(
    ServerSettings.ServerSettingsService.layerTest({ environmentName: KITSHN_NAME }),
  ),
);

it.effect("resends the config when only the kitshn provenance of the label changes", () =>
  Effect.gen(function* () {
    const settings = yield* ServerSettings.ServerSettingsService;
    const environment = yield* ServerEnvironment.ServerEnvironment;
    const loadConfig = environment.getDescriptor.pipe(
      Effect.map((descriptor) => ({ environment: descriptor }) as unknown as ServerConfig),
    );
    const updates = yield* environmentLabelUpdates(loadConfig, {
      label: KITSHN_NAME,
      labelFromKitshn: false,
    }).pipe(Stream.take(1), Stream.runCollect, Effect.forkScoped({ startImmediately: true }));

    // The owner's name equals the kitshn name; clearing it keeps the text and changes the source.
    yield* settings.updateSettings({ environmentName: "" });

    const [snapshot] = yield* Fiber.join(updates);
    assert.equal(snapshot?.config.environment.label, KITSHN_NAME);
    assert.isTrue(snapshot?.config.environment.labelFromKitshn);
  }).pipe(Effect.scoped, Effect.provide(layer)),
);
