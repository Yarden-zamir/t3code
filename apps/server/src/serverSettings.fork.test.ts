import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  type BackgroundNetworkOverrides,
  blocksAllBackgroundNetwork,
  RECOMMENDED_BACKGROUND_NETWORK_OVERRIDES,
  ServerSettings,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import * as ServerSecretStore from "./auth/ServerSecretStore.ts";
import * as ServerConfig from "./config.ts";
import * as SqlitePersistence from "./persistence/Sqlite.ts";
import * as ManagedPolicy from "./policy/ManagedPolicy.ts";
import * as ServerSettingsModule from "./serverSettings.ts";

const decodeServerSettingsJson = Schema.decodeUnknownEffect(Schema.fromJsonString(ServerSettings));

const layerServerSettings = ServerSettingsModule.layer.pipe(
  Layer.provide(ServerSecretStore.layer),
  Layer.provide(ManagedPolicy.layerTest()),
  Layer.provideMerge(Layer.fresh(SqlitePersistence.layerMemory)),
  Layer.provideMerge(
    Layer.fresh(ServerConfig.layerTest(process.cwd(), { prefix: "t3code-server-settings-fork-" })),
  ),
);

it.layer(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))("fork server settings", (it) => {
  it.effect(
    "stores background network kinds whole, so block all and a partial record survive a reload",
    () =>
      Effect.gen(function* () {
        const config = yield* ServerConfig.ServerConfig;
        const fs = yield* FileSystem.FileSystem;
        const service = yield* ServerSettingsModule.ServerSettingsService;
        const saved = Effect.fn(function* (overrides: BackgroundNetworkOverrides) {
          yield* service.updateSettings({ backgroundNetworkOverrides: overrides });
          const raw = yield* fs.readFileString(config.settingsPath);
          return {
            stored: (JSON.parse(raw) as Record<string, unknown>).backgroundNetworkOverrides,
            reloaded: (yield* decodeServerSettingsJson(raw)).backgroundNetworkOverrides,
          };
        });

        // A machine that blocks every kind: the default has entries, so `{}` must be written.
        assert.deepStrictEqual(yield* saved({}), { stored: {}, reloaded: {} });
        // An entry equal to the default must not be stripped, or the reload loses the other kinds.
        assert.deepStrictEqual(yield* saved({ kitshn: "allow" }), {
          stored: { kitshn: "allow" },
          reloaded: { kitshn: "allow" },
        });
        assert.deepStrictEqual(yield* saved(RECOMMENDED_BACKGROUND_NETWORK_OVERRIDES), {
          stored: undefined,
          reloaded: RECOMMENDED_BACKGROUND_NETWORK_OVERRIDES,
        });
      }).pipe(Effect.provide(layerServerSettings)),
  );

  it.effect.each([
    { file: "invalid JSON", raw: `{ "backgroundNetworkOverrides": ` },
    {
      file: "an invalid field",
      raw: `{ "backgroundNetworkOverrides": {}, "environmentName": 123 }`,
    },
  ])("blocks every background contact when the settings file holds $file", ({ raw }) =>
    Effect.gen(function* () {
      const config = yield* ServerConfig.ServerConfig;
      const fs = yield* FileSystem.FileSystem;
      yield* fs.writeFileString(config.settingsPath, raw);
      const service = yield* ServerSettingsModule.ServerSettingsService;
      const settings = yield* service.getSettings;
      assert.isTrue(blocksAllBackgroundNetwork(settings));
    }).pipe(Effect.provide(layerServerSettings)),
  );
});
