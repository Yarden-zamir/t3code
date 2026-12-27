import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  type BackgroundNetworkOverrides,
  allowsBackgroundNetwork,
  blocksAllBackgroundNetwork,
  RECOMMENDED_BACKGROUND_NETWORK_OVERRIDES,
} from "@t3tools/contracts/forkSettings";
import type { ManagedPolicyDocument } from "@t3tools/contracts/managedPolicy";
import { ServerSettings } from "@t3tools/contracts/settings";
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

const layerWithPolicy = (policy?: ManagedPolicyDocument) =>
  ServerSettingsModule.layer.pipe(
    Layer.provide(ServerSecretStore.layer),
    Layer.provide(ManagedPolicy.layerTest(policy)),
    Layer.provideMerge(Layer.fresh(SqlitePersistence.layerMemory)),
    Layer.provideMerge(
      Layer.fresh(
        ServerConfig.layerTest(process.cwd(), { prefix: "t3code-server-settings-fork-" }),
      ),
    ),
  );
const layerServerSettings = layerWithPolicy();
const policy = (
  settings: NonNullable<ManagedPolicyDocument["settings"]>,
): ManagedPolicyDocument => ({
  schemaVersion: 1,
  organization: "Example Corp",
  settings,
});

it.layer(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))("fork server settings", (it) => {
  it.effect("keeps the accounts beside a damaged kind icon, and a newer icon after a save", () =>
    Effect.gen(function* () {
      const config = yield* ServerConfig.ServerConfig;
      const fs = yield* FileSystem.FileSystem;
      const providerTypeIcons = { codex: { kind: "sticker", url: "x" }, pi: { kind: "emoji" } };
      const providerInstances = { claude_demo: { driver: "claudeAgent", displayName: "Demo" } };
      yield* fs.writeFileString(
        config.settingsPath,
        JSON.stringify({ providerInstances, providerTypeIcons }),
      );
      const service = yield* ServerSettingsModule.ServerSettingsService;
      const settings = yield* service.getSettings;
      assert.include(Object.keys(settings.providerInstances), "claude_demo");
      yield* service.updateSettings({ threadAddressing: true });
      const raw = JSON.parse(yield* fs.readFileString(config.settingsPath)) as {
        readonly providerTypeIcons: unknown;
      };
      assert.deepStrictEqual(raw.providerTypeIcons, providerTypeIcons);
    }).pipe(Effect.provide(layerServerSettings)),
  );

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

  it.effect("blocks one kind against a main switch that a managed policy locks off", () =>
    Effect.gen(function* () {
      const service = yield* ServerSettingsModule.ServerSettingsService;
      yield* service.updateSettings({
        setBackgroundNetworkKind: { contact: "telemetry", blocked: true },
      });
      const settings = yield* service.getSettings;
      assert.isFalse(settings.blockBackgroundNetwork);
      assert.isFalse(allowsBackgroundNetwork(settings, "telemetry", undefined));
    }).pipe(
      Effect.provide(
        layerWithPolicy(policy({ blockBackgroundNetwork: { value: false, locked: true } })),
      ),
    ),
  );

  it.effect("keeps a saved block-all under a managed default for the kinds", () =>
    Effect.gen(function* () {
      const config = yield* ServerConfig.ServerConfig;
      const fs = yield* FileSystem.FileSystem;
      yield* fs.writeFileString(config.settingsPath, `{ "backgroundNetworkOverrides": {} }`);
      const service = yield* ServerSettingsModule.ServerSettingsService;
      assert.deepStrictEqual((yield* service.getSettings).backgroundNetworkOverrides, {});
    }).pipe(
      Effect.provide(
        layerWithPolicy(
          policy({ backgroundNetworkOverrides: { value: { appUpdates: "allow" }, locked: false } }),
        ),
      ),
    ),
  );

  it.effect("blocks every kind for an invalid file, even under a main switch locked off", () =>
    Effect.gen(function* () {
      const config = yield* ServerConfig.ServerConfig;
      const fs = yield* FileSystem.FileSystem;
      yield* fs.writeFileString(
        config.settingsPath,
        `{ "backgroundNetworkOverrides": { "telemetry": "block" }, "environmentName": 123 }`,
      );
      const service = yield* ServerSettingsModule.ServerSettingsService;
      const settings = yield* service.getSettings;
      assert.isFalse(settings.blockBackgroundNetwork);
      assert.isTrue(blocksAllBackgroundNetwork(settings));
    }).pipe(
      Effect.provide(
        layerWithPolicy(policy({ blockBackgroundNetwork: { value: false, locked: true } })),
      ),
    ),
  );

  it.effect.each([
    { file: "an empty file", raw: "{}" },
    { file: "a name only", raw: `{ "environmentName": "x" }` },
  ])("lays a managed default of one kind over the recommended kinds for $file", ({ raw }) =>
    Effect.gen(function* () {
      const config = yield* ServerConfig.ServerConfig;
      const fs = yield* FileSystem.FileSystem;
      yield* fs.writeFileString(config.settingsPath, raw);
      const service = yield* ServerSettingsModule.ServerSettingsService;
      assert.deepStrictEqual((yield* service.getSettings).backgroundNetworkOverrides, {
        appUpdates: "allow",
        providerUpdates: "allow",
        kitshn: "block",
      });
    }).pipe(
      Effect.provide(
        layerWithPolicy(
          policy({ "backgroundNetworkOverrides.kitshn": { value: "block", locked: false } }),
        ),
      ),
    ),
  );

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

  it.effect("keeps history retention off for a broken file even under a managed lock", () =>
    Effect.gen(function* () {
      const config = yield* ServerConfig.ServerConfig;
      const fs = yield* FileSystem.FileSystem;
      yield* fs.writeFileString(config.settingsPath, '{"toolOutputClearAfterDays": tru');
      const service = yield* ServerSettingsModule.ServerSettingsService;
      const settings = yield* service.getSettings;
      assert.isNull(settings.toolOutputClearAfterDays);
      assert.isNull(settings.toolOutputTruncateAfterDays);
    }).pipe(
      Effect.provide(
        layerWithPolicy(
          policy({
            toolOutputClearAfterDays: { value: 180, locked: true },
            toolOutputTruncateAfterDays: { value: 30, locked: true },
          }),
        ),
      ),
    ),
  );
});
