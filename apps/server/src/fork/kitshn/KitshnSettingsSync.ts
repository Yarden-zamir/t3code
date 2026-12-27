/**
 * Fork: the T3 settings in the kitshn plugin states (K-709). The shared state holds the part of
 * every machine; the machine state holds this machine's part. This server applies the shared part,
 * then its own part over it, to its files. Machine-local settings never leave this machine.
 */
import {
  KEYBINDINGS_SETTING_KEY,
  isMachineLocalSetting,
  ScopedSettingValues,
  SettingValues,
  withoutMachineLocalSettings,
} from "@t3tools/contracts/machineMap";
import type {
  MachineMapClientState,
  MachineMapShareSettingsInput,
  MachineMapShareSettingsResult,
} from "@t3tools/contracts/machineMapClient";
import {
  ServerSettings as ServerSettingsSchema,
  type ServerSettings as ServerSettingsValue,
  ServerSettingsPatch,
} from "@t3tools/contracts/settings";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import { stableStringify } from "@t3tools/shared/relaySigning";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../../config.ts";
import * as EnvironmentTheme from "../../environmentTheme.ts";
import * as ServerSettings from "../../serverSettings.ts";
import {
  SYNC_SETTING_KEY,
  withCurrentCommands,
  withSyncedKeybindings,
  writeSyncedKeybindings,
} from "../machineMap/keybindingSync.ts";
import {
  applyThemeSettings,
  THEME_SETTING_KEYS,
  withSharedThemes,
} from "../machineMap/themeSync.ts";
import * as KitshnConnection from "./KitshnConnection.ts";
import * as KitshnGrants from "./KitshnGrants.ts";
import * as KitshnProvider from "./KitshnProvider.ts";
import { settingChangeProblem } from "./kitshnSettingRules.ts";

const decodePatch = Schema.decodeUnknownEffect(ServerSettingsPatch);
const CLIENT_STATE_REFRESH = Duration.seconds(30);

/**
 * The effective server settings as they last applied here, and the machine that they belong to. A
 * value applies once per change in kitshn, also over a restart. When both sides changed, kitshn wins.
 */
const AppliedRecord = Schema.Struct({ machineId: Schema.String, server: SettingValues });
const APPLIED_FILE = "kitshn-applied-settings.json";
const AppliedRecordJson = Schema.fromJsonString(AppliedRecord);
const decodeApplied = Schema.decodeEffect(AppliedRecordJson);
const encodeApplied = Schema.encodeEffect(AppliedRecordJson);
const sameValue = (left: unknown, right: unknown) =>
  stableStringify(left) === stableStringify(right);
const withRenamedRules = (values: SettingValues): SettingValues =>
  Object.hasOwn(values, KEYBINDINGS_SETTING_KEY)
    ? { ...values, [KEYBINDINGS_SETTING_KEY]: withCurrentCommands(values[KEYBINDINGS_SETTING_KEY]) }
    : values;
const encodeServerSettings = Schema.encodeEffect(ServerSettingsSchema);

/** K-709: the shared part, then this machine's part over it. */
export const effectiveSettings = (state: {
  readonly settings: unknown;
  readonly sharedSettings: unknown;
}): ScopedSettingValues => {
  const shared = KitshnProvider.settingsPart(state.sharedSettings);
  const machine = KitshnProvider.settingsPart(state.settings);
  return {
    server: { ...shared.server, ...machine.server },
    client: { ...shared.client, ...machine.client },
  };
};

/** MM-411: the shared part with the saved values of `input.server` and the `input.client` values. */
export const sharedPartAfterShare = (
  shared: ScopedSettingValues,
  savedServer: SettingValues,
  input: MachineMapShareSettingsInput,
): ScopedSettingValues => {
  const server = { ...shared.server };
  for (const key of input.server) {
    if (!isMachineLocalSetting("server", key) && Object.hasOwn(savedServer, key)) {
      server[key] = savedServer[key];
    }
  }
  return {
    server,
    client: { ...shared.client, ...withoutMachineLocalSettings("client", input.client) },
  };
};

export class KitshnSettingsSync extends Context.Service<
  KitshnSettingsSync,
  {
    /** Applies this machine's part of the settings for the life of the server. Never fails. */
    readonly run: Effect.Effect<void>;
    /** What a client needs of the kitshn connection, then each change (`machineMap.subscribe`). */
    readonly clientState: Stream.Stream<MachineMapClientState>;
    /**
     * MM-411: puts the saved values of `input.server` and the `input.client` values in the shared
     * part. `shared` is false when this server is not on kitshn: the change stays a bulk edit.
     */
    readonly share: (
      input: MachineMapShareSettingsInput,
    ) => Effect.Effect<MachineMapShareSettingsResult>;
  }
>()("t3/fork/kitshn/KitshnSettingsSync") {}

const make = Effect.gen(function* () {
  const provider = yield* KitshnProvider.KitshnProvider;
  const plugin = Option.getOrUndefined(
    yield* Effect.serviceOption(KitshnConnection.KitshnConnection),
  );
  const acceptedMcp = Effect.gen(function* () {
    if (!plugin) return;
    const origin = yield* plugin.mcpOrigin;
    return origin && (yield* plugin.acceptedOrigins).includes(origin) ? origin : undefined;
  });
  const grants = yield* KitshnGrants.KitshnGrants;
  const settings = yield* ServerSettings.ServerSettingsService;
  const config = yield* ServerConfig.ServerConfig;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const environmentThemes = yield* EnvironmentTheme.EnvironmentThemeService;

  const reportedServerSettings = Effect.fn("KitshnSettingsSync.reportedServerSettings")(function* (
    current: ServerSettingsValue,
  ) {
    const encoded = yield* encodeServerSettings(
      // Fork machines and clients that read t3.settings decode secret references.
      ServerSettings.redactServerSettingsForClient(current, { secretReferences: true }),
    );
    return yield* withSyncedKeybindings(
      fileSystem,
      config.keybindingsConfigPath,
      withSharedThemes(
        withoutMachineLocalSettings("server", encoded as Record<string, unknown>),
        yield* environmentThemes.current,
      ),
    );
  });

  /** Applies the `changed` keys of `values`, and returns the keys that could not apply. */
  const applyServerSettings = Effect.fn("KitshnSettingsSync.applyServerSettings")(function* (
    values: SettingValues,
    changed: ReadonlySet<string>,
    recorded: boolean,
  ) {
    const failed = new Set<string>();
    if (changed.size === 0) return failed;
    const saved = yield* settings.getSettings;
    const current = yield* reportedServerSettings(saved);
    const patch: Record<string, unknown> = {};
    const themes: Record<string, unknown> = {};
    for (const key of changed) {
      const value = values[key];
      if (key === KEYBINDINGS_SETTING_KEY || sameValue(current[key], value)) continue;
      if (THEME_SETTING_KEYS.has(key)) themes[key] = value;
      // One bad value must not block the others.
      else if (settingChangeProblem({ scope: "server", key, value }, {}) === null) {
        patch[key] = value;
      } else failed.add(key);
    }
    if (failed.size > 0) {
      yield* Effect.logWarning("kitshn settings: skipped settings that do not apply here.", {
        keys: [...failed],
      });
    }
    // The switch of this machine decides, unless this change is the switch. Without a record, a
    // file that already syncs can hold local changes, so it stays.
    const syncedBefore = saved.keybindingSync;
    const synced = changed.has(SYNC_SETTING_KEY) ? values[SYNC_SETTING_KEY] === true : syncedBefore;
    const rulesChanged = recorded && changed.has(KEYBINDINGS_SETTING_KEY);
    if (
      Object.hasOwn(values, KEYBINDINGS_SETTING_KEY) &&
      synced &&
      (rulesChanged || !syncedBefore) &&
      // Before the patch, so a sync that turns on does not report the old rules.
      !(yield* writeSyncedKeybindings(
        config.keybindingsConfigPath,
        values[KEYBINDINGS_SETTING_KEY],
      ))
    ) {
      failed.add(KEYBINDINGS_SETTING_KEY);
    }
    if (Object.keys(patch).length > 0) {
      yield* decodePatch(patch).pipe(
        Effect.flatMap(settings.updateSettings),
        Effect.catch((error) => {
          for (const key of Object.keys(patch)) failed.add(key);
          return Effect.logWarning("kitshn settings: could not save the settings.", {
            cause: error.message,
          });
        }),
      );
    }
    // After the patch: `t3 theme set` merges into the settings file that the patch wrote.
    const failedThemes = yield* applyThemeSettings({
      settingsPath: config.settingsPath,
      themesDir: config.environmentThemesDir,
      changed: themes,
      current,
    });
    for (const key of failedThemes) failed.add(key);
    return failed;
  });

  const appliedPath = path.join(config.stateDir, APPLIED_FILE);
  const readApplied = Effect.gen(function* () {
    if (!(yield* fileSystem.exists(appliedPath))) return null;
    return yield* decodeApplied(yield* fileSystem.readFileString(appliedPath));
  }).pipe(
    Effect.catch((error) =>
      Effect.logWarning("kitshn settings: could not read what applied before.", {
        cause: error.message,
      }).pipe(Effect.as(null)),
    ),
  );

  const run: KitshnSettingsSync["Service"]["run"] = Effect.gen(function* () {
    let applied = yield* readApplied;
    let last: KitshnProvider.KitshnSettingsParts | null = null;
    let unsaved = false;

    const apply = Effect.fnUntraced(function* (parts: KitshnProvider.KitshnSettingsParts) {
      const { machineId, settings: machine, sharedSettings: shared } = parts;
      // Half a state looks like a change of every key in the missing half.
      if (machineId === undefined || machine === undefined || shared === undefined) return;
      if (parts !== last) {
        last = parts;
        const values = withRenamedRules(
          effectiveSettings({ settings: machine, sharedSettings: shared }).server,
        );
        const before = applied?.machineId === machineId ? withRenamedRules(applied.server) : null;
        const changed = new Set(
          Object.keys(values).filter(
            (key) =>
              before === null ||
              !Object.hasOwn(before, key) ||
              !sameValue(before[key], values[key]),
          ),
        );
        const failed = yield* applyServerSettings(values, changed, before !== null);
        const server = Object.fromEntries(
          Object.entries(values).filter(([key]) => !failed.has(key)),
        );
        unsaved ||= before === null || !sameValue(before, server);
        applied = { machineId, server };
      }
      if (!unsaved || applied === null) return;
      const contents = yield* encodeApplied(applied);
      yield* writeFileStringAtomically({ filePath: appliedPath, contents });
      unsaved = false;
    });

    yield* provider.settingsParts.pipe(
      Stream.runForEach((parts) =>
        apply(parts).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("kitshn settings: could not apply or record the settings.", {
              cause: String(cause),
            }),
          ),
        ),
      ),
    );
  }).pipe(
    Effect.provideService(FileSystem.FileSystem, fileSystem),
    Effect.provideService(Path.Path, path),
  );

  // The machine and the link proxy change without an event of their own, so a tick reads them
  // again; the dedupe below sends only a real change.
  const clientState: KitshnSettingsSync["Service"]["clientState"] = Stream.zipLatestAll(
    provider.state,
    provider.connection,
    Stream.tick(CLIENT_STATE_REFRESH),
  ).pipe(
    Stream.mapEffect(([state, connection]) =>
      Effect.all([grants.active, grants.machine, provider.linkSocket, acceptedMcp]).pipe(
        Effect.map(([joined, machine, linkSocket, mcpOrigin]): MachineMapClientState => ({
          joined,
          machine,
          settings: effectiveSettings(state),
          connection: {
            status: connection.status,
            detail: connection.detail,
            reachedMachines: new Set(state.peers.map((peer) => peer.machineId)).size,
            linkProxy: linkSocket !== null,
            cardError: state.cardError,
            ...(mcpOrigin ? { mcpOrigin } : {}),
          },
        })),
      ),
    ),
    Stream.changesWith((left, right) => stableStringify(left) === stableStringify(right)),
  );

  return KitshnSettingsSync.of({
    run,
    clientState,
    share: Effect.fn("KitshnSettingsSync.share")(
      function* (input) {
        if (!(yield* grants.active)) return { shared: false };
        const saved = yield* reportedServerSettings(yield* settings.getSettings);
        yield* provider.updateSharedSettings((shared) =>
          sharedPartAfterShare(shared, saved, input),
        );
        return { shared: true };
      },
      Effect.provideService(FileSystem.FileSystem, fileSystem),
      Effect.provideService(Path.Path, path),
      Effect.catch((error) =>
        Effect.logWarning("kitshn settings: could not store the shared settings.", {
          cause: error.message,
        }).pipe(Effect.as({ shared: false })),
      ),
    ),
  });
});

export const layer = Layer.effect(KitshnSettingsSync, make);
