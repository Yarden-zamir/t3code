import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";

import * as ServerSecretStore from "./auth/ServerSecretStore.ts";
import * as ServerConfig from "./config.ts";
import * as SqlitePersistence from "./persistence/Sqlite.ts";
import * as ManagedPolicy from "./policy/ManagedPolicy.ts";
import * as ServerSettingsModule from "./serverSettings.ts";

const layerServerSettings = ServerSettingsModule.layer.pipe(
  Layer.provide(ServerSecretStore.layer),
  Layer.provide(ManagedPolicy.layerTest()),
  Layer.provideMerge(Layer.fresh(SqlitePersistence.layerMemory)),
  Layer.provideMerge(
    Layer.fresh(
      ServerConfig.layerTest(process.cwd(), { prefix: "t3code-server-settings-fork-test-" }),
    ),
  ),
);

it.layer(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))("fork server settings", (it) => {
  it.effect.each([
    { label: "malformed JSON", broken: '{"toolOutputClearAfterDays": null, "x": tru' },
    {
      label: "an invalid unrelated field",
      broken:
        '{"toolOutputTruncateAfterDays": null, "toolOutputClearAfterDays": null, "usageHistoryRetentionDays": 0}',
    },
  ])("keeps history retention off when settings.json has $label", ({ broken }) =>
    Effect.gen(function* () {
      const serverConfig = yield* ServerConfig.ServerConfig;
      const fileSystem = yield* FileSystem.FileSystem;
      const serverSettings = yield* ServerSettingsModule.ServerSettingsService;
      yield* fileSystem.writeFileString(serverConfig.settingsPath, broken);

      const settings = yield* serverSettings.getSettings;
      assert.isNull(settings.toolOutputTruncateAfterDays);
      assert.isNull(settings.toolOutputClearAfterDays);
    }).pipe(Effect.provide(layerServerSettings)),
  );
});
