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
  type ServerSettingsError,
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
import * as References from "effect/References";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../../config.ts";
import * as EnvironmentTheme from "../../environmentTheme.ts";
import * as ServerSettings from "../../serverSettings.ts";
import {
  withCurrentCommands,
  withSyncedKeybindings,
  type WriteOutcome,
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
const AppliedRecord = Schema.Struct({
  machineId: Schema.String,
  server: SettingValues,
  /** The client values that kitshn said last. A record of an older version has none. */
  client: Schema.optionalKey(SettingValues),
});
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
/** The errors of the settings service that stay until the value or the policy changes. */
const POLICY_REFUSALS: ReadonlySet<ServerSettingsError["operation"]> = new Set([
  "write-managed-setting",
  "use-disallowed-provider",
]);
const encodeServerSettings = Schema.encodeEffect(ServerSettingsSchema);
const TYPE_ICONS_KEY = "providerTypeIcons";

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

/** The keys of this machine's own part, or null while it did not arrive or cannot be read. */
const ownServerKeys = ({ settings: part }: KitshnProvider.KitshnSettingsParts) =>
  part === null
    ? []
    : Option.getOrNull(
        Option.map(KitshnProvider.decodeSettingsPart(part), ({ server }) => Object.keys(server)),
      );
/** A machine that never joined kitshn has no own part. */
const ownKeysKnown = (joined: boolean, parts: KitshnProvider.KitshnSettingsParts) => {
  const keys = joined ? ownServerKeys(parts) : [];
  return keys === null ? {} : { ownServerKeys: keys };
};

/** The effective settings of `parts`, or null while a part did not arrive. */
const wholeSettings = (parts: KitshnProvider.KitshnSettingsParts) =>
  // Half a state looks like a change of every key in the missing half.
  parts.settings === undefined || parts.sharedSettings === undefined
    ? null
    : effectiveSettings({ settings: parts.settings, sharedSettings: parts.sharedSettings });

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

  /** Applies the `changed` keys of `values`. A key without an outcome applied. */
  const applyServerSettings = Effect.fn("KitshnSettingsSync.applyServerSettings")(function* (
    values: SettingValues,
    changed: ReadonlySet<string>,
    /** The values that applied last; null without a record. */
    before: SettingValues | null,
  ) {
    const outcomes = new Map<string, WriteOutcome>();
    if (changed.size === 0) return outcomes;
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
      } else outcomes.set(key, "refused");
    }
    if (outcomes.size > 0) {
      yield* Effect.logWarning("kitshn settings: skipped settings that do not apply here.", {
        keys: [...outcomes.keys()],
      });
    }
    // A key that a policy locks refuses the whole write, and the error can name it by a newer name.
    // So the keys then go one by one.
    const writes = [Object.keys(patch)];
    for (const keys of writes) {
      if (keys.length === 0) continue;
      const saving = yield* decodePatch(
        Object.fromEntries(keys.map((key) => [key, patch[key]])),
      ).pipe(Effect.flatMap(settings.updateSettings), Effect.result);
      if (saving._tag === "Success") continue;
      const error = saving.failure;
      const refused = error._tag !== "ServerSettingsError" || POLICY_REFUSALS.has(error.operation);
      if (refused && keys.length > 1) {
        writes.push(...keys.map((key) => [key]));
        continue;
      }
      for (const key of keys) outcomes.set(key, refused ? "refused" : "failed");
      yield* Effect.logWarning("kitshn settings: could not save the settings.", {
        keys,
        cause: error.message,
      });
    }
    // The switch as it is now decides: a managed policy can refuse the one from kitshn. Without a
    // record, a file that already syncs can hold local changes, so it stays.
    const { keybindingSync: synced } = yield* settings.getSettings;
    const rules = values[KEYBINDINGS_SETTING_KEY];
    const rulesChanged = before !== null && changed.has(KEYBINDINGS_SETTING_KEY);
    // "All environments" saves here before it shares, so there the local switch is on already.
    const turnedOn = before?.["keybindingSync"] === false && changed.has("keybindingSync");
    if (rules !== undefined && synced && (rulesChanged || turnedOn || !saved.keybindingSync)) {
      const written = yield* writeSyncedKeybindings(config.keybindingsConfigPath, rules);
      outcomes.set(KEYBINDINGS_SETTING_KEY, written);
    }
    // After the patch: `t3 theme set` merges into the settings file that the patch wrote.
    const themeOutcomes = yield* applyThemeSettings({
      settingsPath: config.settingsPath,
      themesDir: config.environmentThemesDir,
      changed: themes,
      current,
    });
    for (const [key, outcome] of themeOutcomes) outcomes.set(key, outcome);
    return outcomes;
  });

  /** The icons that kitshn no longer holds go here too, or a later save would share them again. */
  const clearDroppedTypeIcons = Effect.fnUntraced(function* (
    before: SettingValues | null,
    values: SettingValues,
  ) {
    const dropped = before?.[TYPE_ICONS_KEY];
    if (dropped === undefined || Object.hasOwn(values, TYPE_ICONS_KEY)) return;
    // Icons that this machine changed since then are not the dropped ones.
    if (!sameValue((yield* settings.getSettings)[TYPE_ICONS_KEY], dropped)) return;
    yield* settings.updateSettings({ [TYPE_ICONS_KEY]: {} }).pipe(
      Effect.catchIf(
        (error) => POLICY_REFUSALS.has(error.operation),
        () => Effect.void,
      ),
    );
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

  let applied = yield* readApplied;
  /** The last client values from kitshn. Clients get them until both parts are here again. */
  let lastClient = applied && { machineId: applied.machineId, values: applied.client ?? {} };

  const run: KitshnSettingsSync["Service"]["run"] = Effect.gen(function* () {
    let last: KitshnProvider.KitshnSettingsParts | null = null;
    let warned: KitshnProvider.KitshnSettingsParts | null = null;
    let unsaved = false;
    /** The keys of `last` whose write failed. Each tick tries them again, without a new warning. */
    let retry: ReadonlySet<string> = new Set();

    const apply = Effect.fnUntraced(function* (parts: KitshnProvider.KitshnSettingsParts) {
      const { machineId } = parts;
      const whole = wholeSettings(parts);
      if (machineId === undefined || whole === null) return;
      if (parts !== last || retry.size > 0) {
        unsaved ||= !sameValue(lastClient?.values, whole.client);
        lastClient = { machineId, values: whole.client };
        const values = withRenamedRules(whole.server);
        const before = applied?.machineId === machineId ? withRenamedRules(applied.server) : null;
        yield* clearDroppedTypeIcons(before, values);
        const again = parts === last;
        const isRecorded = (key: string) =>
          before !== null && Object.hasOwn(before, key) && sameValue(before[key], values[key]);
        const changed = again
          ? retry
          : new Set(Object.keys(values).filter((key) => !isRecorded(key)));
        const applying = applyServerSettings(values, changed, before);
        const outcomes = yield* again
          ? applying.pipe(Effect.provideService(References.MinimumLogLevel, "Error"))
          : applying;
        // The rules also go into the file when only the switch changed, so the outcome comes first.
        const holds = (key: string) =>
          outcomes.has(key) ? outcomes.get(key) === "applied" : changed.has(key) || isRecorded(key);
        const server = Object.fromEntries(Object.entries(values).filter(([key]) => holds(key)));
        retry = new Set([...outcomes.keys()].filter((key) => outcomes.get(key) === "failed"));
        unsaved ||= before === null || !sameValue(before, server);
        applied = { machineId, server };
        last = parts;
      }
      if (!unsaved || applied === null) return;
      // A search address of the owner can hold a key, so it stays out of the file.
      const { browserCustomSearchUrl: _url, ...client } = whole.client;
      const contents = yield* encodeApplied({ ...applied, client });
      yield* writeFileStringAtomically({ filePath: appliedPath, contents });
      unsaved = false;
    });

    yield* provider.settingsParts.pipe(
      Stream.runForEach((parts) =>
        apply(parts).pipe(
          Effect.catchCause((cause) => {
            // Each tick brings the same parts and tries again. It warns once for them.
            if (parts === warned) return Effect.void;
            warned = parts;
            return Effect.logWarning("kitshn settings: could not apply or record the settings.", {
              cause: String(cause),
            });
          }),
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
    provider.settingsParts,
    provider.connection,
    Stream.tick(CLIENT_STATE_REFRESH),
  ).pipe(
    Stream.mapEffect(([state, parts, connection]) =>
      Effect.all([grants.active, grants.machine, provider.linkSocket, acceptedMcp]).pipe(
        Effect.map(([joined, machine, linkSocket, mcpOrigin]): MachineMapClientState => ({
          joined,
          machine,
          settings: {
            server: effectiveSettings(state).server,
            client:
              wholeSettings(parts)?.client ??
              (lastClient?.machineId === (parts.machineId ?? machine?.id)
                ? lastClient?.values
                : undefined) ??
              {},
          },
          ...ownKeysKnown(joined, parts),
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
        const parts = Option.getOrElse(yield* Stream.runHead(provider.settingsParts), () => ({}));
        const own = ownServerKeys(parts);
        // The saved map of a machine with its own icons is not the shared one.
        const server = input.server.filter(
          (key) => key !== TYPE_ICONS_KEY || own?.includes(key) === false,
        );
        if (server.length === 0 && input.server.length > 0) return { shared: false };
        const saved = yield* reportedServerSettings(yield* settings.getSettings);
        yield* provider.updateSharedSettings((shared) =>
          sharedPartAfterShare(shared, saved, { ...input, server }),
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
