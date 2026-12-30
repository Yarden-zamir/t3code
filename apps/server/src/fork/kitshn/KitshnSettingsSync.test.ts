import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import type * as PlatformError from "effect/PlatformError";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";

import type { ScopedSettingValues } from "@t3tools/contracts/machineMap";
import type { ManagedPolicyDocument } from "@t3tools/contracts/managedPolicy";
import { ServerSettingsError } from "@t3tools/contracts/settings";
import * as ServerConfig from "../../config.ts";
import * as EnvironmentTheme from "../../environmentTheme.ts";
import * as ServerSecretStore from "../../auth/ServerSecretStore.ts";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import * as ManagedPolicy from "../../policy/ManagedPolicy.ts";
import * as ServerSettings from "../../serverSettings.ts";
import { SELF } from "../machineMap/MachineMap.testkit.ts";
import { KitshnRequestError } from "./KitshnConnection.ts";
import * as KitshnGrants from "./KitshnGrants.ts";
import { fixedKitshnGrants } from "./KitshnGrants.testkit.ts";
import * as KitshnProvider from "./KitshnProvider.ts";
import * as KitshnSettingsSync from "./KitshnSettingsSync.ts";

const { effectiveSettings, shareProblem } = KitshnSettingsSync;

describe("effectiveSettings", () => {
  it("applies the machine part over the shared part, and ignores what only the shared part holds", () => {
    expect(
      effectiveSettings({
        sharedSettings: { server: { a: 1, b: 1 }, client: { c: 1 } },
        settings: { server: { b: 2 }, client: {} },
      }),
    ).toEqual({ server: { a: 1, b: 2 }, client: { c: 1 } });
    expect(
      effectiveSettings({
        sharedSettings: null,
        settings: { server: { providerTypeIcons: {}, b: 2 }, client: {} },
      }).server,
    ).toEqual({ b: 2 });
    expect(effectiveSettings({ sharedSettings: "broken", settings: null })).toEqual({
      server: {},
      client: {},
    });
  });
});

describe("shareProblem", () => {
  it("refuses a value that is missing, is invalid or belongs to one machine", () => {
    const problem = (
      server: ReadonlyArray<string>,
      serverValues?: Record<string, unknown>,
      client: Record<string, unknown> = {},
    ) => shareProblem({ server, client, ...(serverValues ? { serverValues } : {}) });
    expect(problem(["branchNamePrefix"], { branchNamePrefix: "all" }, { chatWidth: "x" })).toEqual(
      expect.any(String),
    );
    expect(problem(["branchNamePrefix"], { branchNamePrefix: "all" })).toBeNull();
    // An older app sends only the names.
    expect(problem(["branchNamePrefix"])).toContain("without the value");
    expect(problem(["branchNamePrefix"], { branchNamePrefix: 7 })).not.toBeNull();
    expect(problem(["worktreesDirectory"], { worktreesDirectory: "/tmp" })).not.toBeNull();
    expect(problem([], { retiredSetting: 1 })).not.toBeNull();
    expect(problem([], {}, { browserProfiles: [] })).not.toBeNull();
  });
});

const rules = (command: string) => [{ key: "mod+j", command }];
type Values = Readonly<Record<string, unknown>>;
const SHARED: Values = {
  keybindingSync: true,
  keybindings: rules("terminal.toggle"),
  branchNamePrefix: "shared",
};
const LOCAL = ["chat.new", "local"];
const KITSHN = { ...SHARED, keybindings: rules("diff.toggle"), branchNamePrefix: "kitshn" };
type Parts = KitshnProvider.KitshnSettingsParts;

/** The two parts as kitshn stores them, for one join of this machine. */
const both = (machine: Values | null, shared: Values | null, machineId = "place-self") => ({
  machineId,
  settings: machine && { server: machine, client: {} },
  sharedSettings: shared && { server: shared, client: {} },
});
const ARRIVALS = {
  together: (parts: ReturnType<typeof both>) => [parts],
  "machine first": ({ sharedSettings: _, ...half }: ReturnType<typeof both>) => [half],
  "shared first": ({ settings: _, ...half }: ReturnType<typeof both>) => [half],
} satisfies Record<string, (parts: ReturnType<typeof both>) => ReadonlyArray<Parts>>;
type Arrival = keyof typeof ARRIVALS;
const arrive = (arrival: Arrival, parts: ReturnType<typeof both>): ReadonlyArray<Parts> =>
  arrival === "together" ? [parts] : [...ARRIVALS[arrival](parts), parts];

const NOTHING_SAID: KitshnProvider.KitshnProviderState = {
  machineId: null,
  appCardId: null,
  cardError: null,
  settings: null,
  sharedSettings: null,
  peers: [],
};

/** One machine whose files stay while its T3 starts again and again. */
const makeMachine = Effect.fn("test.makeMachine")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const config = yield* ServerConfig.ServerConfig;
  const settings = yield* ServerSettings.ServerSettingsService;
  const file = config.keybindingsConfigPath;
  const commands = (suffix = "") =>
    fs
      .readFileString(file + suffix)
      .pipe(
        Effect.map((text) =>
          (JSON.parse(text) as ReturnType<typeof rules>).map(({ command }) => command),
        ),
      );
  const kitshn = { shared: { server: {}, client: {} } as ScopedSettingValues, answers: true };
  let sync: KitshnSettingsSync.KitshnSettingsSync["Service"];
  const start = (settingsParts: Stream.Stream<Parts>) =>
    Layer.build(
      KitshnSettingsSync.layer.pipe(
        Layer.provide(
          Layer.mergeAll(
            Layer.succeed(
              KitshnProvider.KitshnProvider,
              KitshnProvider.KitshnProvider.of({
                run: Effect.void,
                state: Stream.make(NOTHING_SAID).pipe(Stream.concat(Stream.never)),
                settingsParts,
                linkSocket: Effect.succeed(null),
                settled: Effect.void,
                connection: Stream.make({ status: "connecting" as const, detail: null }).pipe(
                  Stream.concat(Stream.never),
                ),
                updateSharedSettings: (update) => {
                  if (!kitshn.answers) {
                    return Effect.fail(new KitshnRequestError({ message: "no answer" }));
                  }
                  kitshn.shared = update(kitshn.shared);
                  return Effect.void;
                },
              }),
            ),
            Layer.succeed(KitshnGrants.KitshnGrants, fixedKitshnGrants(false)),
            EnvironmentTheme.layer,
          ),
        ),
      ),
    ).pipe(Effect.map(Context.get(KitshnSettingsSync.KitshnSettingsSync)));
  const edit = (command: string) => fs.writeFileString(file, JSON.stringify(rules(command)));
  return {
    settings,
    commands,
    edit,
    kitshn,
    prefix: settings.getSettings.pipe(Effect.map((saved) => saved.branchNamePrefix)),
    save: (branchNamePrefix: string) => settings.updateSettings({ branchNamePrefix }),
    /** What the app does after a save for all machines. `T3` runs then, so use it in `live`. */
    share: (input: Parameters<typeof sync.share>[0]) => Effect.suspend(() => sync.share(input)),
    recordPath: `${config.stateDir}/kitshn-applied-settings.json`,
    editBoth: Effect.andThen(
      edit(LOCAL[0]!),
      settings.updateSettings({ branchNamePrefix: LOCAL[1]! }),
    ),
    /** One life of T3: each push of kitshn, or what happens between two of them. */
    live: (
      steps: ReadonlyArray<
        Parts | Effect.Effect<unknown, ServerSettingsError | PlatformError.PlatformError>
      >,
    ) =>
      Effect.gen(function* () {
        const settingsParts = Stream.fromIterable(steps).pipe(
          Stream.rechunk(1),
          Stream.mapEffect((step) =>
            Effect.isEffect(step)
              ? step.pipe(Effect.orDie, Effect.as<ReadonlyArray<Parts>>([]))
              : Effect.succeed([step]),
          ),
          Stream.flattenIterable,
        );
        sync = yield* start(settingsParts);
        yield* sync.run;
      }).pipe(Effect.scoped),
    /** The client settings that a client gets first from a T3 that starts and knows `parts`. */
    clientAfterStart: (parts: Parts) =>
      start(Stream.make(parts).pipe(Stream.concat(Stream.never))).pipe(
        Effect.flatMap((sync) => Stream.runHead(sync.clientState)),
        Effect.map((state) => Option.getOrThrow(state).settings.client),
        Effect.scoped,
      ),
    /** The command of the file and the setting. */
    holds: Effect.gen(function* () {
      return [...(yield* commands()), (yield* settings.getSettings).branchNamePrefix];
    }),
  };
});

const configLayer = ServerConfig.layerTest(process.cwd(), { prefix: "kitshn-sync-" }).pipe(
  Layer.provideMerge(NodeServices.layer),
);
const machineLayer = () => Layer.mergeAll(ServerSettings.layerTest(), configLayer);

/** The real settings service under a managed policy. */
const managedLayer = (settings: NonNullable<ManagedPolicyDocument["settings"]>) =>
  ServerSettings.layer.pipe(
    Layer.provide(ServerSecretStore.layer),
    Layer.provide(
      ManagedPolicy.layerTest({ schemaVersion: 1, organization: "Example Corp", settings }),
    ),
    Layer.provide(SqlitePersistence.layerMemory),
    Layer.provideMerge(configLayer),
    Layer.provide(NodeCrypto.layer),
  );

const FROM_KITSHN = ["diff.toggle", "kitshn"];
const FIRST = both({}, SHARED);
const { keybindings: _rules, branchNamePrefix: _prefix, ...SWITCH_ONLY } = SHARED;
/** What changed after the first apply, on which side, and what the machine holds then. */
const CASES = [
  { who: "nobody", local: false, next: FIRST, holds: ["terminal.toggle", "shared"] },
  { who: "this machine", local: true, next: FIRST, holds: LOCAL },
  {
    who: "this machine, and another key in kitshn",
    local: true,
    next: both({}, { ...SHARED, terminalThreads: true }),
    holds: LOCAL,
  },
  { who: "kitshn", local: false, next: both({}, KITSHN), holds: FROM_KITSHN },
  { who: "both sides", local: true, next: both({}, KITSHN), holds: FROM_KITSHN },
  {
    who: "this machine, and kitshn drops the keys",
    local: true,
    next: both({}, SWITCH_ONLY),
    holds: LOCAL,
  },
  {
    who: "this machine, and a value moves to the machine part",
    local: true,
    next: both(SHARED, null),
    holds: LOCAL,
  },
];

const TABLE = CASES.flatMap((row) =>
  (Object.keys(ARRIVALS) as Arrival[]).flatMap((arrival) =>
    (["on", "off"] as const).map((t3) => ({ ...row, arrival, t3 })),
  ),
);

describe("run", () => {
  it.effect.each(TABLE)("$who changed, T3 $t3, $arrival", ({ local, next, holds, arrival, t3 }) =>
    Effect.gen(function* () {
      const machine = yield* makeMachine();
      const edit = local ? machine.editBoth : Effect.void;
      const later = arrive(arrival, next);
      if (t3 === "on") yield* machine.live([FIRST, edit, ...later]);
      else {
        yield* machine.live([FIRST]);
        yield* edit;
        yield* machine.live(later);
      }
      expect(yield* machine.holds).toEqual(holds);
      if (local && holds === FROM_KITSHN) {
        expect(yield* machine.commands(".bak")).toEqual(["chat.new"]);
      }
      // A second restart changes nothing.
      yield* machine.live(later);
      expect(yield* machine.holds).toEqual(holds);
    }).pipe(Effect.provide(machineLayer())),
  );

  it.effect("a value that moves from the machine part to the shared part is no change", () =>
    Effect.gen(function* () {
      const machine = yield* makeMachine();
      yield* machine.live([both(SHARED, null)]);
      yield* machine.editBoth;
      for (const arrival of Object.keys(ARRIVALS) as Arrival[]) {
        yield* machine.live(arrive(arrival, FIRST));
        expect(yield* machine.holds).toEqual(LOCAL);
      }
    }).pipe(Effect.provide(machineLayer())),
  );

  it.effect("half a start applies and records nothing, and a shared list made later applies", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const machine = yield* makeMachine();
      yield* machine.edit("chat.new");
      yield* machine.live([{ machineId: "place-self", settings: { server: SHARED, client: {} } }]);
      expect(yield* fs.exists(machine.recordPath)).toBe(false);
      expect((yield* machine.settings.getSettings).branchNamePrefix).toBe("t3");

      yield* machine.live([both({ keybindingSync: true }, null)]);
      expect(yield* machine.commands()).toEqual(["chat.new"]);
      yield* machine.live([both({ keybindingSync: true }, { keybindings: rules("diff.toggle") })]);
      expect(yield* machine.commands()).toEqual(["diff.toggle"]);
    }).pipe(Effect.provide(machineLayer())),
  );

  it.effect("without a record of this join, a file that already syncs stays", () =>
    Effect.gen(function* () {
      const machine = yield* makeMachine();
      yield* machine.settings.updateSettings({ keybindingSync: true });
      yield* machine.editBoth;
      yield* machine.live([FIRST]);
      expect(yield* machine.holds).toEqual(["chat.new", "shared"]);
      yield* machine.editBoth;
      // The same values from another workspace: not the record of this join.
      yield* machine.live([both({}, SHARED, "place-other")]);
      expect(yield* machine.holds).toEqual(["chat.new", "shared"]);
      yield* machine.live([both({}, KITSHN, "place-other")]);
      expect(yield* machine.holds).toEqual(FROM_KITSHN);
    }).pipe(Effect.provide(machineLayer())),
  );

  it.effect("the switch of this machine decides, until kitshn changes the switch", () =>
    Effect.gen(function* () {
      const machine = yield* makeMachine();
      yield* machine.live([FIRST]);
      yield* machine.settings.updateSettings({ keybindingSync: false });
      yield* machine.edit("chat.new");
      yield* machine.live([both({}, KITSHN)]);
      expect(yield* machine.commands()).toEqual(["chat.new"]);
      yield* machine.live([both({}, { ...KITSHN, keybindingSync: false }), both({}, KITSHN)]);
      expect(yield* machine.commands()).toEqual(["diff.toggle"]);
    }).pipe(Effect.provide(machineLayer())),
  );

  it.effect("clients keep the last client values until both parts are here again", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const machine = yield* makeMachine();
      const said = (client: Values, machineId: string = SELF) => ({
        ...both({}, SHARED, machineId),
        sharedSettings: { server: SHARED, client },
      });
      const wide = { chatWidth: "wide" };
      const address = "https://search.example/?key=secret&q=%s";
      yield* machine.live([said({ ...wide, browserCustomSearchUrl: address })]);
      const record = yield* fs.readFileString(machine.recordPath);
      expect(record).not.toContain("secret");

      // Not an empty state: a client would forget what it applied and reset its local value.
      expect(yield* machine.clientAfterStart({})).toEqual(wide);
      expect(yield* machine.clientAfterStart(ARRIVALS["machine first"](said({}))[0]!)).toEqual(
        wide,
      );
      expect(yield* machine.clientAfterStart({ machineId: "place-other" })).toEqual({});
      // Removed in kitshn while T3 was off.
      expect(yield* machine.clientAfterStart(said({}))).toEqual({});
      yield* machine.live([said({})]);
      expect(yield* machine.clientAfterStart({})).toEqual({});

      // The record of an older version has no client values, and it is still a record.
      yield* fs.writeFileString(
        machine.recordPath,
        JSON.stringify({ machineId: SELF, server: SHARED }),
      );
      yield* machine.editBoth;
      yield* machine.live([said(wide)]);
      expect(yield* machine.holds).toEqual(LOCAL);
      expect(yield* machine.clientAfterStart({})).toEqual(wide);
    }).pipe(Effect.provide(machineLayer())),
  );

  it.effect("a switch turned on for all machines also takes the list where that was done", () =>
    Effect.gen(function* () {
      const machine = yield* makeMachine();
      yield* machine.live([both({}, { ...SHARED, keybindingSync: false })]);
      yield* machine.edit("chat.new");
      // "All environments" saves on this machine first, then shares.
      yield* machine.settings.updateSettings({ keybindingSync: true });
      yield* machine.live([FIRST]);
      expect(yield* machine.commands()).toEqual(["terminal.toggle"]);
      expect(yield* machine.commands(".bak")).toEqual(["chat.new"]);
      yield* machine.edit("chat.new");
      yield* machine.live([FIRST]);
      expect(yield* machine.commands()).toEqual(["chat.new"]);
    }).pipe(Effect.provide(machineLayer())),
  );

  it.effect("rules that fail while the sync turns on go again, at a tick or a restart", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const { keybindingsConfigPath } = yield* ServerConfig.ServerConfig;
      const backup = `${keybindingsConfigPath}.bak`;
      const freeBackup = fs.remove(backup, { recursive: true, force: true });
      const machine = yield* makeMachine();
      const tick = [FIRST, freeBackup, FIRST];
      for (const lives of [[tick], [[FIRST, freeBackup], [FIRST]]]) {
        yield* machine.live([both({}, { ...SHARED, keybindingSync: false })]);
        yield* machine.edit("chat.new");
        yield* freeBackup;
        // A folder in place of the backup refuses the copy of the old rules.
        yield* fs.makeDirectory(backup);
        for (const steps of lives) yield* machine.live(steps);
        expect(yield* machine.commands()).toEqual(["terminal.toggle"]);
        expect(yield* machine.commands(".bak")).toEqual(["chat.new"]);
      }
    }).pipe(Effect.provide(machineLayer())),
  );

  it.effect("settings that cannot be read apply at a later tick, with one warning", () => {
    const warnings: Array<string> = [];
    const logger = Logger.make(({ logLevel, message }) => {
      if (logLevel === "Warn") warnings.push(String(message));
    });
    return Effect.gen(function* () {
      const machine = yield* makeMachine();
      let readable = true;
      const settings = ServerSettings.ServerSettingsService.of({
        ...machine.settings,
        getSettings: Effect.suspend(() =>
          readable
            ? machine.settings.getSettings
            : Effect.fail(
                new ServerSettingsError({ settingsPath: "/test", operation: "read-file" }),
              ),
        ),
      });
      const setReadable = (next: boolean) =>
        Effect.sync(() => {
          readable = next;
        });
      yield* machine
        .live([setReadable(false), FIRST, FIRST, FIRST, setReadable(true), FIRST])
        .pipe(Effect.provideService(ServerSettings.ServerSettingsService, settings));
      expect(yield* machine.holds).toEqual(["terminal.toggle", "shared"]);
      expect(warnings.filter((text) => text.includes("could not apply"))).toHaveLength(1);
    }).pipe(Effect.provide(Layer.merge(machineLayer(), Logger.layer([logger]))));
  });

  it.effect("a switch that a managed policy refuses replaces no rules and blocks no setting", () =>
    Effect.gen(function* () {
      const machine = yield* makeMachine();
      yield* machine.edit("chat.new");
      yield* machine.live([both({}, null), FIRST]);
      expect((yield* machine.settings.getSettings).keybindingSync).toBe(false);
      expect(yield* machine.holds).toEqual(["chat.new", "shared"]);
      yield* machine.live([FIRST]);
      expect(yield* machine.commands()).toEqual(["chat.new"]);
    }).pipe(Effect.provide(managedLayer({ keybindingSync: { value: false, locked: true } }))),
  );

  it.effect("a lock that kitshn names by an old name blocks no other setting", () =>
    Effect.gen(function* () {
      const machine = yield* makeMachine();
      yield* machine.live([both({}, { compactIdleThreads: true, branchNamePrefix: "shared" })]);
      const saved = yield* machine.settings.getSettings;
      expect([saved.idleCompaction, saved.branchNamePrefix]).toEqual(["off", "shared"]);
    }).pipe(Effect.provide(managedLayer({ idleCompaction: { value: "off", locked: true } }))),
  );

  it.effect("a failed write goes again at each tick, and a refused key does not", () => {
    const warnings: Array<string> = [];
    const logger = Logger.make(({ logLevel, message }) => {
      if (logLevel === "Warn") warnings.push(String(message));
    });
    return Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const { keybindingsConfigPath } = yield* ServerConfig.ServerConfig;
      const machine = yield* makeMachine();
      const refuse = (operation: "write-file" | "write-managed-setting") =>
        Effect.fail(new ServerSettingsError({ settingsPath: "/test", operation }));
      let full = false;
      let lockedTries = 0;
      const settings = ServerSettings.ServerSettingsService.of({
        ...machine.settings,
        updateSettings: (patch) => {
          if (full) return refuse("write-file");
          if (patch.terminalThreads === undefined) return machine.settings.updateSettings(patch);
          lockedTries++;
          return refuse("write-managed-setting");
        },
      });
      const seen: Array<number> = [];
      const note = Effect.sync(() => seen.push(warnings.length, lockedTries));
      const setFull = (next: boolean) => Effect.sync(() => (full = next));
      // A folder in place of the backup refuses the copy of the old rules.
      const backup = `${keybindingsConfigPath}.bak`;
      const next = both({}, { ...KITSHN, terminalThreads: true });
      yield* machine
        .live([
          FIRST,
          setFull(true),
          fs.makeDirectory(backup),
          next,
          note,
          next,
          note,
          setFull(false),
          fs.remove(backup, { recursive: true }),
          next,
          note,
          next,
          note,
        ])
        .pipe(Effect.provideService(ServerSettings.ServerSettingsService, settings));
      expect(yield* machine.holds).toEqual(FROM_KITSHN);
      // One warning for the settings and one for the rules, then silence. The locked key was tried
      // with the others and alone, and never again.
      expect(seen).toEqual([2, 0, 2, 0, 2, 2, 2, 2]);
    }).pipe(Effect.provide(Layer.merge(machineLayer(), Logger.layer([logger]))));
  });

  it.effect("old names of the same rules are no change, and a patch command never applies", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const machine = yield* makeMachine();
      const oldNames = { ...SHARED, keybindings: rules("sidebar.nextGroup") };
      yield* machine.live([both({}, { ...oldNames, setMcpServerEager: { id: "a", eager: true } })]);
      const record = yield* fs.readFileString(machine.recordPath);
      expect(record).not.toContain("setMcpServerEager");
      expect(yield* machine.commands()).toEqual(["sidebar.nextTab"]);
      // As an older version recorded it.
      yield* fs.writeFileString(
        machine.recordPath,
        record.replace("sidebar.nextTab", "sidebar.nextGroup"),
      );
      yield* machine.edit("chat.new");
      yield* machine.live([both({}, oldNames)]);
      yield* machine.live([both({}, { ...SHARED, keybindings: rules("sidebar.nextTab") })]);
      expect(yield* machine.commands()).toEqual(["chat.new"]);
    }).pipe(Effect.provide(machineLayer())),
  );

  it.effect("a change that could not apply is due again at the next start", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const { keybindingsConfigPath } = yield* ServerConfig.ServerConfig;
      const machine = yield* makeMachine();
      yield* machine.live([FIRST]);
      yield* fs.writeFileString(keybindingsConfigPath, "{ broken");
      yield* machine.live([both({}, KITSHN)]);
      expect(yield* fs.readFileString(keybindingsConfigPath)).toBe("{ broken");
      yield* machine.edit("chat.new");
      yield* machine.live([both({}, KITSHN)]);
      expect(yield* machine.commands()).toEqual(["diff.toggle"]);
    }).pipe(Effect.provide(machineLayer())),
  );

  it.effect(
    "a record that cannot be read resets no local setting, and reads at a later tick",
    () => {
      const warnings: Array<string> = [];
      const logger = Logger.make(({ logLevel, message }) => {
        if (logLevel === "Warn") warnings.push(String(message));
      });
      return Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const machine = yield* makeMachine();
        yield* machine.live([both({}, SHARED)]);
        yield* machine.editBoth;
        const away = `${machine.recordPath}.away`;
        yield* fs.rename(machine.recordPath, away);
        // A folder in its place refuses the read.
        yield* fs.makeDirectory(machine.recordPath);
        const next = both({}, { ...SHARED, terminalThreads: true });
        const heal = fs
          .remove(machine.recordPath, { recursive: true })
          .pipe(Effect.andThen(fs.rename(away, machine.recordPath)));
        const held: Array<ReadonlyArray<string>> = [];
        const note = Effect.gen(function* () {
          held.push([
            ...(yield* machine.commands()),
            (yield* machine.settings.getSettings).branchNamePrefix,
          ]);
        });
        yield* machine.live([next, next, note, heal, next]);
        expect(held).toEqual([LOCAL]);
        expect(yield* machine.holds).toEqual(LOCAL);
        expect((yield* machine.settings.getSettings).terminalThreads).toBe(true);
        expect(warnings.filter((text) => text.includes("could not apply"))).toHaveLength(1);
      }).pipe(Effect.provide(Layer.merge(machineLayer(), Logger.layer([logger]))));
    },
  );

  it.effect("a damaged record resets no local setting, and later changes of kitshn apply", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const machine = yield* makeMachine();
      yield* machine.live([FIRST]);
      yield* machine.editBoth;
      yield* fs.writeFileString(machine.recordPath, "{ broken");
      yield* machine.live([FIRST]);
      expect(yield* machine.holds).toEqual(LOCAL);
      yield* machine.live([both({}, KITSHN)]);
      expect(yield* machine.holds).toEqual(FROM_KITSHN);
    }).pipe(Effect.provide(machineLayer())),
  );

  it.effect("a record that could not be written is written at the next tick", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const machine = yield* makeMachine();
      yield* machine.live([
        // A folder in its place refuses the write.
        fs.makeDirectory(`${machine.recordPath}/blocked`, { recursive: true }),
        FIRST,
        machine.editBoth,
        fs.remove(machine.recordPath, { recursive: true }),
        FIRST,
      ]);
      yield* machine.live([FIRST]);
      expect(yield* machine.holds).toEqual(LOCAL);
    }).pipe(Effect.provide(machineLayer())),
  );
});

const prefix = (branchNamePrefix: string) => ({ branchNamePrefix });
const forAll = (value: string) => ({
  server: ["branchNamePrefix"],
  serverValues: prefix(value),
  client: {},
});

describe("share", () => {
  it.effect.each([
    { who: "the server that shares", input: forAll("all") },
    {
      who: "another server that saved it",
      input: { server: [], client: {}, saved: prefix("all") },
    },
  ])("a later local value stays when the shared one comes back: $who", ({ who, input }) =>
    Effect.gen(function* () {
      const machine = yield* makeMachine();
      yield* machine.live([
        both({}, prefix("old")),
        machine.save("all"),
        // The share of the first save arrives after the second save.
        machine.save("mine"),
        machine.share(input),
        // A push of another setting before the shared value.
        both({}, { ...prefix("old"), terminalThreads: true }),
        both({}, prefix("all")),
        both({}, prefix("all")),
      ]);
      expect(yield* machine.prefix).toBe("mine");
      if (who === "the server that shares") {
        expect(machine.kitshn.shared.server).toEqual(prefix("all"));
      }
      // It is on the record, so a restart keeps the local value too. Later changes apply.
      yield* machine.live([both({}, prefix("all"))]);
      expect(yield* machine.prefix).toBe("mine");
      yield* machine.live([both({}, prefix("theirs")), both({}, prefix("all"))]);
      expect(yield* machine.prefix).toBe("all");
    }).pipe(Effect.provide(machineLayer())),
  );

  it.effect("two quick saves for all machines end with the second one", () =>
    Effect.gen(function* () {
      const machine = yield* makeMachine();
      yield* machine.live([
        both({}, prefix("old")),
        machine.save("first"),
        machine.share(forAll("first")),
        machine.save("second"),
        machine.share(forAll("second")),
        both({}, prefix("first")),
        both({}, prefix("second")),
      ]);
      expect(yield* machine.prefix).toBe("second");
    }).pipe(Effect.provide(machineLayer())),
  );

  it.effect("a value of another machine between the save and its echo ends with the echo", () =>
    Effect.gen(function* () {
      const machine = yield* makeMachine();
      yield* machine.live([
        both({}, prefix("old")),
        machine.save("all"),
        machine.share(forAll("all")),
        both({}, prefix("theirs")),
        both({}, prefix("all")),
      ]);
      expect(yield* machine.prefix).toBe("all");
    }).pipe(Effect.provide(machineLayer())),
  );

  it.effect("a refused share never publishes the current value of the machine", () =>
    Effect.gen(function* () {
      const machine = yield* makeMachine();
      const answers: Array<unknown> = [];
      const share = (input: Parameters<typeof machine.share>[0]) =>
        machine.share(input).pipe(Effect.map((answer) => answers.push(answer)));
      const down = Effect.sync(() => {
        machine.kitshn.answers = false;
      });
      yield* machine.live([
        both({}, null),
        machine.save("private"),
        share({ server: ["branchNamePrefix"], client: {} }),
        share({ server: ["keybindings"], client: {} }),
        down,
        share(forAll("all")),
      ]);
      expect(answers).toEqual(answers.map(() => ({ shared: false, failed: true })));
      expect(answers).toHaveLength(3);
      expect(machine.kitshn.shared).toEqual({ server: {}, client: {} });
    }).pipe(Effect.provide(machineLayer())),
  );
});
