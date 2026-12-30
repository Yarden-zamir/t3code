import { KeybindingsConfig } from "@t3tools/contracts/keybindings";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import * as ServerConfig from "../config.ts";
import * as Keybindings from "../keybindings.ts";
import { syncedKeybindingRules } from "./machineMap/keybindingSync.ts";

const decodeKeybindingsConfigJson = Schema.decodeUnknownEffect(
  Schema.fromJsonString(KeybindingsConfig),
);

const layerKeybindings = () =>
  Keybindings.layer.pipe(
    Layer.provideMerge(
      Layer.fresh(ServerConfig.layerTest(process.cwd(), { prefix: "t3code-sidebar-tab-keys-" })),
    ),
  );

it.layer(NodeServices.layer)("sidebar tab keybindings", (it) => {
  it.effect("renames the old sidebar group commands of keybindings.json at start", () =>
    Effect.gen(function* () {
      const { keybindingsConfigPath } = yield* ServerConfig.ServerConfig;
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const keybindings = yield* Keybindings.Keybindings;
      yield* fileSystem.makeDirectory(path.dirname(keybindingsConfigPath), { recursive: true });
      yield* fileSystem.writeFileString(
        keybindingsConfigPath,
        `[
          { "key": "mod+1", "command": "sidebar.group.1", "when": "sidebarFocus" },
          { "key": "mod+alt+[", "command": "sidebar.previousGroup" }
        ]`,
      );

      yield* keybindings.syncDefaultKeybindingsOnStartup;

      const rules = yield* decodeKeybindingsConfigJson(
        yield* fileSystem.readFileString(keybindingsConfigPath),
      );
      assert.deepInclude(rules, { key: "mod+1", command: "sidebar.tab.1", when: "sidebarFocus" });
      assert.deepInclude(rules, { key: "mod+alt+[", command: "sidebar.previousTab" });
      const { issues } = yield* keybindings.loadConfigState;
      assert.deepStrictEqual(issues, []);
    }).pipe(Effect.provide(layerKeybindings())),
  );

  it.effect("a save returns what it wrote to keybindings.json, for the other machines", () =>
    Effect.gen(function* () {
      const { keybindingsConfigPath } = yield* ServerConfig.ServerConfig;
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const keybindings = yield* Keybindings.Keybindings;
      yield* fileSystem.makeDirectory(path.dirname(keybindingsConfigPath), { recursive: true });
      // A command of a newer version stays in the file, so it stays in the answer.
      const newer = { key: "mod+9", command: "newer.command" };
      yield* fileSystem.writeFileString(keybindingsConfigPath, JSON.stringify([newer]));
      const rule = { key: "mod+8", command: "terminal.toggle" } as const;
      const read = fileSystem
        .readFileString(keybindingsConfigPath)
        .pipe(Effect.map((text) => JSON.parse(text) as unknown));
      const saved = yield* keybindings.upsertKeybindingRule(rule);
      assert.deepEqual(saved.entries, (yield* read) as never);
      assert.deepInclude(saved.entries ?? [], newer as never);
      assert.deepInclude(saved.entries ?? [], rule as never);
      // Another machine gets rules only, without the fields that a hand edit left in the file.
      const byHand = [{ ...newer, note: "mine" }, { command: "no key" }];
      assert.deepEqual(syncedKeybindingRules(byHand), [newer]);
      const removed = yield* keybindings.removeKeybindingRule(rule);
      assert.deepEqual(removed.entries, (yield* read) as never);
      assert.lengthOf(removed.entries ?? [], (saved.entries?.length ?? 0) - 1);
    }).pipe(Effect.provide(layerKeybindings())),
  );
});
