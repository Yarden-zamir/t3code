import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../../config.ts";
import * as EnvironmentTheme from "../../environmentTheme.ts";
import * as ServerSettings from "../../serverSettings.ts";
import * as KitshnGrants from "./KitshnGrants.ts";
import { fixedKitshnGrants } from "./KitshnGrants.testkit.ts";
import * as KitshnProvider from "./KitshnProvider.ts";
import * as KitshnSettingsSync from "./KitshnSettingsSync.ts";

const { effectiveSettings, sharedPartAfterShare } = KitshnSettingsSync;

describe("effectiveSettings", () => {
  it("applies the machine part over the shared part, and reads a broken part as empty", () => {
    expect(
      effectiveSettings({
        sharedSettings: { server: { a: 1, b: 1 }, client: { c: 1 } },
        settings: { server: { b: 2 }, client: {} },
      }),
    ).toEqual({ server: { a: 1, b: 2 }, client: { c: 1 } });
    expect(effectiveSettings({ sharedSettings: "broken", settings: null })).toEqual({
      server: {},
      client: {},
    });
  });
});

describe("sharedPartAfterShare", () => {
  it("shares the saved values of the named keys, and never a machine-local setting", () => {
    expect(
      sharedPartAfterShare(
        { server: { kept: 1 }, client: {} },
        { theme: "dark", providerInstances: { secret: true } },
        {
          server: ["theme", "providerInstances", "notSaved"],
          client: { font: "mono", browserProfiles: [] },
        },
      ),
    ).toEqual({ server: { kept: 1, theme: "dark" }, client: { font: "mono" } });
  });
});

const rules = (command: string) => [{ key: "mod+j", command }];
const SHARED = {
  keybindingSync: true,
  keybindings: rules("terminal.toggle"),
  terminalThreads: true,
};
type Part = Readonly<Record<string, unknown>> | null;

/** One machine whose files stay while its T3 starts again and again. */
const makeMachine = Effect.fn("test.makeMachine")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const config = yield* ServerConfig.ServerConfig;
  const settings = yield* ServerSettings.ServerSettingsService;
  const file = config.keybindingsConfigPath;
  return {
    settings,
    /** One life of T3: kitshn pushes `parts` one after the other, as `[machine, shared]`. */
    start: (...parts: ReadonlyArray<readonly [machine: Part, shared: Part]>) =>
      Effect.gen(function* () {
        const part = (server: Part) => (server === null ? null : { server, client: {} });
        const state = Stream.fromIterable(
          parts.map(([machine, shared]) => ({
            machineId: "place-self",
            appCardId: machine === null ? null : "card-1",
            cardError: null,
            peers: [],
            settings: part(machine),
            sharedSettings: part(shared),
          })),
        );
        const sync = yield* Layer.build(
          KitshnSettingsSync.layer.pipe(
            Layer.provide(
              Layer.mergeAll(
                Layer.succeed(
                  KitshnProvider.KitshnProvider,
                  KitshnProvider.KitshnProvider.of({
                    run: Effect.void,
                    state,
                    linkSocket: Effect.succeed(null),
                    settled: Effect.void,
                    connection: Stream.never,
                    updateSharedSettings: () => Effect.void,
                  }),
                ),
                Layer.succeed(KitshnGrants.KitshnGrants, fixedKitshnGrants(false)),
                EnvironmentTheme.layer,
              ),
            ),
          ),
        );
        yield* Context.get(sync, KitshnSettingsSync.KitshnSettingsSync).run;
      }).pipe(Effect.scoped),
    edit: (command: string) => fs.writeFileString(file, JSON.stringify(rules(command))),
    commands: (suffix = "") =>
      fs
        .readFileString(file + suffix)
        .pipe(
          Effect.map((text) =>
            (JSON.parse(text) as ReturnType<typeof rules>).map(({ command }) => command),
          ),
        ),
    terminalThreads: settings.getSettings.pipe(Effect.map((current) => current.terminalThreads)),
  };
});

const machineLayer = Layer.mergeAll(
  ServerSettings.layerTest(),
  ServerConfig.layerTest(process.cwd(), { prefix: "kitshn-sync-" }),
).pipe(Layer.provideMerge(NodeServices.layer));

describe("run", () => {
  it.effect("a restart without a change in kitshn keeps the file and the settings", () =>
    Effect.gen(function* () {
      const machine = yield* makeMachine();
      yield* machine.start([{}, null], [{}, SHARED]);
      expect(yield* machine.commands()).toEqual(["terminal.toggle"]);

      yield* machine.edit("chat.new");
      yield* machine.settings.updateSettings({ terminalThreads: false });
      // kitshn pushes the machine part and the shared part one after the other, in any order.
      yield* machine.start([{}, null], [{}, SHARED]);
      yield* machine.start([null, SHARED], [{}, SHARED]);
      expect(yield* machine.commands()).toEqual(["chat.new"]);
      expect(yield* machine.terminalThreads).toBe(false);
    }).pipe(Effect.provide(machineLayer)),
  );

  it.effect("a start applies what changed in kitshn while T3 was off, and only that", () =>
    Effect.gen(function* () {
      const machine = yield* makeMachine();
      yield* machine.start([{}, SHARED]);
      // Both sides changed the rules: kitshn wins, and the local file stays as the backup.
      yield* machine.edit("chat.new");
      yield* machine.settings.updateSettings({ terminalThreads: false });
      const changed = { ...SHARED, keybindings: rules("diff.toggle") };
      yield* machine.start([{}, null], [{}, changed]);
      expect(yield* machine.commands()).toEqual(["diff.toggle"]);
      expect(yield* machine.commands(".bak")).toEqual(["chat.new"]);
      expect(yield* machine.terminalThreads).toBe(false);
      // A change back is a change too.
      yield* machine.start([{}, null], [{}, changed], [{}, SHARED]);
      expect(yield* machine.commands()).toEqual(["terminal.toggle"]);
    }).pipe(Effect.provide(machineLayer)),
  );

  it.effect("without a record, a file that already syncs waits for the next change", () =>
    Effect.gen(function* () {
      const machine = yield* makeMachine();
      yield* machine.settings.updateSettings({ keybindingSync: true });
      yield* machine.edit("chat.new");
      yield* machine.start([{}, null], [{}, SHARED]);
      expect(yield* machine.commands()).toEqual(["chat.new"]);
      yield* machine.start([{}, null], [{}, { ...SHARED, keybindings: rules("diff.toggle") }]);
      expect(yield* machine.commands()).toEqual(["diff.toggle"]);
    }).pipe(Effect.provide(machineLayer)),
  );

  it.effect("a change that could not apply is due again at the next start", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const { keybindingsConfigPath } = yield* ServerConfig.ServerConfig;
      const machine = yield* makeMachine();
      yield* machine.start([{}, SHARED]);
      const changed = { ...SHARED, keybindings: rules("diff.toggle") };
      yield* fs.writeFileString(keybindingsConfigPath, "{ broken");
      yield* machine.start([{}, changed]);
      expect(yield* fs.readFileString(keybindingsConfigPath)).toBe("{ broken");
      yield* machine.edit("chat.new");
      yield* machine.start([{}, null], [{}, changed]);
      expect(yield* machine.commands()).toEqual(["diff.toggle"]);
    }).pipe(Effect.provide(machineLayer)),
  );
});
