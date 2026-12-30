/**
 * Fork: the T3 settings in the kitshn plugin states (K-709). The shared state holds the part of
 * every machine; the machine state holds this machine's part. This server applies the shared part,
 * then its own part over it, to its files. Machine-local settings never leave this machine.
 */
import {
  KEYBINDINGS_SETTING_KEY,
  ScopedSettingValues,
  type SettingScope,
  SettingValues,
  withoutAllMachinesSettings,
  withoutMachineLocalSettings,
} from "@t3tools/contracts/machineMap";
import type { SaveForAllInput, SaveForAllResult } from "@t3tools/contracts/forkSaveForAll";
import type { MachineMapClientState } from "@t3tools/contracts/machineMapClient";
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
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as Struct from "effect/Struct";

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
import { mergedSetting, settingChangeProblem, settingFieldsLike } from "./kitshnSettingRules.ts";

const decodePatch = Schema.decodeUnknownEffect(ServerSettingsPatch);
const CLIENT_STATE_REFRESH = Duration.seconds(30);
/** A save answers after this time also without an answer of kitshn. */
const PUBLISH_LIMIT = Duration.seconds(5);
const SCOPES = ["server", "client"] as const;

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

/** K-709: the shared part, then this machine's part over it. */
export const effectiveSettings = (state: {
  readonly settings: unknown;
  readonly sharedSettings: unknown;
}): ScopedSettingValues => {
  const shared = KitshnProvider.settingsPart(state.sharedSettings);
  const machine = KitshnProvider.settingsPart(state.settings);
  return {
    server: { ...shared.server, ...withoutAllMachinesSettings(machine.server) },
    client: { ...shared.client, ...machine.client },
  };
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
     * MM-411: one save for all machines. Runs `save` and publishes the values that it wrote.
     * A failed publish leaves the save as it is.
     */
    readonly saveForAll: <E>(
      save: Effect.Effect<SettingValues, E>,
      input: Pick<SaveForAllInput, "client" | "retry">,
    ) => Effect.Effect<Omit<SaveForAllResult, "settings">, E>;
    /** What `patch` wrote in `saved`, encoded as other machines get it. */
    readonly savedValues: (
      saved: ServerSettingsValue,
      patch: ServerSettingsPatch,
    ) => Effect.Effect<SettingValues>;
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

  const appliedPath = path.join(config.stateDir, APPLIED_FILE);
  let applied: typeof AppliedRecord.Type | null = null;
  /** `unread` after a failed read: nothing applies until the record is here. */
  let record: "unread" | "read" | "damaged" = "unread";
  /** The last client values from kitshn. Clients get them until both parts are here again. */
  let lastClient: { readonly machineId: string; readonly values: SettingValues } | null = null;
  const loadRecord = Effect.gen(function* () {
    if (record !== "unread") return;
    const contents = (yield* fileSystem.exists(appliedPath))
      ? yield* fileSystem.readFileString(appliedPath)
      : null;
    const decoded = contents === null ? null : yield* decodeApplied(contents).pipe(Effect.option);
    // Two callers can read at once. The first one counts.
    if (record !== "unread") return;
    record = "read";
    if (decoded === null) return;
    if (Option.isNone(decoded)) {
      record = "damaged";
      return yield* Effect.logWarning(
        "kitshn settings: the record of what applied before is damaged. This machine keeps its settings until kitshn changes them.",
      );
    }
    applied = decoded.value;
    lastClient = { machineId: applied.machineId, values: applied.client ?? {} };
  });
  yield* loadRecord.pipe(
    Effect.catch((error) =>
      Effect.logWarning("kitshn settings: could not read what applied before. It tries again.", {
        cause: error.message,
      }),
    ),
  );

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
      yield* loadRecord;
      if (parts !== last || retry.size > 0) {
        unsaved ||= !sameValue(lastClient?.values, whole.client);
        lastClient = { machineId, values: whole.client };
        const values = withRenamedRules(whole.server);
        const before =
          record === "damaged"
            ? values
            : applied?.machineId === machineId
              ? withRenamedRules(applied.server)
              : null;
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
        unsaved ||= record === "damaged" || before === null || !sameValue(before, server);
        applied = { machineId, server };
        record = "read";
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
    // An empty state makes the clients forget what they applied. So without the record, they wait
    // for kitshn or for the next try to read it.
    Stream.filterEffect(([, parts]) =>
      loadRecord.pipe(
        Effect.ignore,
        Effect.map(() => record === "read" || wholeSettings(parts) !== null),
      ),
    ),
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

  // The saves reach kitshn in the order of their writes.
  const saves = yield* Semaphore.make(1);
  /** The shared part that kitshn said last, also without a connection. */
  const knownShared = provider.state.pipe(
    Stream.runHead,
    Effect.map(Option.getOrUndefined),
    Effect.map((state) =>
      state?.sharedSettings
        ? KitshnProvider.settingsPart(state.sharedSettings)
        : { server: applied?.server ?? {}, client: lastClient?.values ?? {} },
    ),
  );
  const publish = Effect.fn("KitshnSettingsSync.publish")(function* (
    values: ScopedSettingValues,
    failed: ScopedSettingValues | undefined,
  ) {
    /** What `values` replaces in `from`. */
    const pick = (from: ScopedSettingValues): ScopedSettingValues => ({
      server: Object.fromEntries(
        Object.keys(values.server)
          .filter((key) => Object.hasOwn(from.server, key))
          .map((key) => [key, settingFieldsLike(key, from.server[key], values.server[key])]),
      ),
      client: Struct.pick(from.client, Object.keys(values.client)),
    });
    let isRefused = false;
    let replaces = failed ?? pick(yield* knownShared);
    const sent = yield* provider
      .updateSharedSettings((shared, hasArrived) => {
        // Before the first push, `shared` is empty and says nothing about a change.
        if (hasArrived) {
          const now = pick(shared);
          if (sameValue(now, values)) return shared;
          const isChanged = SCOPES.some((scope) =>
            Object.entries(values[scope]).some(
              ([key, value]) =>
                !sameValue(now[scope][key], value) &&
                !sameValue(now[scope][key], replaces[scope][key]),
            ),
          );
          if (failed !== undefined && isChanged) {
            isRefused = true;
            return shared;
          }
          replaces = now;
        }
        const server = Object.entries(values.server).map(([key, value]) => [
          key,
          mergedSetting(key, shared.server[key], value),
        ]);
        return {
          server: { ...shared.server, ...Object.fromEntries(server) },
          client: { ...shared.client, ...values.client },
        };
      })
      .pipe(Effect.timeout(PUBLISH_LIMIT), Effect.result);
    const share = { values, replaces };
    if (sent._tag === "Success")
      return { status: isRefused ? "refused" : "published", share } as const;
    yield* Effect.logWarning("kitshn settings: could not store the shared settings.", {
      cause: sent.failure.message,
    });
    return { status: "failed", share } as const;
  });
  const saveForAll = Effect.fn("KitshnSettingsSync.saveForAll")(function* <E>(
    save: Effect.Effect<SettingValues, E>,
    { client = {}, retry }: Pick<SaveForAllInput, "client" | "retry">,
  ) {
    const written = { server: yield* save, client };
    const sent = retry?.values ?? written;
    const valid = (scope: SettingScope) =>
      Object.fromEntries(
        Object.entries(sent[scope]).filter(
          ([key, value]) => settingChangeProblem({ scope, key, value }, {}) === null,
        ),
      );
    const values = { server: valid("server"), client: valid("client") };
    const isEmpty = SCOPES.every((scope) => Object.keys(values[scope]).length === 0);
    if (isEmpty || !(yield* grants.active)) {
      return { status: "notOnKitshn", share: { values, replaces: values } } as const;
    }
    return yield* publish(values, retry?.replaces);
  }, saves.withPermit);

  return KitshnSettingsSync.of({
    run,
    clientState,
    savedValues: Effect.fn("KitshnSettingsSync.savedValues")(function* (saved, patch) {
      const values = yield* reportedServerSettings(saved).pipe(Effect.orDie);
      return Object.fromEntries(
        Object.entries(patch)
          .filter(([key]) => Object.hasOwn(values, key))
          .map(([key, value]) => [key, settingFieldsLike(key, values[key], value, null)]),
      );
    }),
    saveForAll,
  });
});

export const layer = Layer.effect(KitshnSettingsSync, make);
