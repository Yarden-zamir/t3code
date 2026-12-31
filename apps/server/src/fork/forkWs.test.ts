import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../config.ts";
import * as EnvironmentTheme from "../environmentTheme.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as ServerSettings from "../serverSettings.ts";
import { environmentLabelUpdates, mobileThemeUpdates } from "./forkWs.ts";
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
      settingsParts: Stream.never,
      linkSocket: Effect.succeed(null),
      settled: Effect.void,
      connection: Stream.never,
      updateSharedSettings: () => Effect.void,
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

it.effect("sends a label update when only the kitshn provenance of the label changes", () =>
  Effect.gen(function* () {
    const settings = yield* ServerSettings.ServerSettingsService;
    const updates = yield* environmentLabelUpdates({
      label: KITSHN_NAME,
      labelFromKitshn: false,
    }).pipe(Stream.take(1), Stream.runCollect, Effect.forkScoped({ startImmediately: true }));

    // The owner's name equals the kitshn name; clearing it keeps the text and changes the source.
    yield* settings.updateSettings({ environmentName: "" });

    const [update] = yield* Fiber.join(updates);
    assert.deepEqual(update, {
      type: "forkEnvironmentLabel",
      label: KITSHN_NAME,
      labelFromKitshn: true,
    });
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

const THEME = {
  name: "Harbor",
  appearance: "light" as const,
  canvas: "#E4E7FF",
  accent: "#5941C7",
};

it.effect("sends a phone the themes only while the setting is on, without CSS and icons", () =>
  Effect.gen(function* () {
    const settings = yield* ServerSettings.ServerSettingsService;
    const themes = yield* EnvironmentTheme.EnvironmentThemeService;
    yield* themes.apply({
      themeId: "harbor",
      theme: { ...THEME, css: ":root {}", icons: { "tab.all": "<svg />" } },
    });
    const events = yield* Queue.unbounded<unknown>();
    yield* mobileThemeUpdates.pipe(
      Stream.runForEach((event) => Queue.offer(events, event.payload.themes)),
      Effect.forkScoped({ startImmediately: true }),
    );
    for (const expected of [THEME, THEME]) {
      yield* settings.updateSettings({ mobilePublishedThemes: true });
      assert.deepEqual(yield* Queue.take(events), [{ id: "harbor", ...expected }]);
      yield* settings.updateSettings({ mobilePublishedThemes: false });
    }
    assert.strictEqual(yield* Queue.size(events), 0);
  }).pipe(
    Effect.scoped,
    Effect.provide(
      EnvironmentTheme.layer.pipe(
        Layer.provideMerge(ServerSettings.ServerSettingsService.layerTest({})),
        Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "t3-fork-ws-" })),
        Layer.provide(NodeServices.layer),
      ),
    ),
  ),
);
