/**
 * Fork: this machine's part of the T3 settings, kept in its kitshn plugin state (K-709).
 * Known limit: no other machine reads that state, so there is no shared part and there are no
 * circle parts; the circle fields of the client contract stay empty. Revisit when kitshn shares it.
 */
import {
  KEYBINDINGS_SETTING_KEY,
  type MachineMapClientState,
  type MachineMapShareSettingsResult,
  isMachineLocalSetting,
  ScopedSettingValues,
  ServerSettings as ServerSettingsSchema,
  type ServerSettings as ServerSettingsValue,
  ServerSettingsPatch,
  type SettingValues,
  withoutMachineLocalSettings,
} from "@t3tools/contracts";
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
import { applyKeybindingSettings, withSyncedKeybindings } from "../machineMap/keybindingSync.ts";
import {
  applyThemeSettings,
  THEME_SETTING_KEYS,
  withSharedThemes,
} from "../machineMap/themeSync.ts";
import * as KitshnGrants from "./KitshnGrants.ts";
import * as KitshnProvider from "./KitshnProvider.ts";

const decodePatch = Schema.decodeUnknownEffect(ServerSettingsPatch);
const CLIENT_STATE_REFRESH = Duration.seconds(30);
const encodeServerSettings = Schema.encodeEffect(ServerSettingsSchema);
const decodePart = Schema.decodeUnknownOption(ScopedSettingValues);
const EMPTY_PART: ScopedSettingValues = { server: {}, client: {} };

/** This machine's part of the settings. A part that does not decode is empty. */
const machinePart = (settings: unknown): ScopedSettingValues =>
  Option.getOrElse(decodePart(settings), () => EMPTY_PART);

/** Why one setting could not be set. */
export class KitshnSettingRefused extends Schema.TaggedError<KitshnSettingRefused>()(
  "KitshnSettingRefused",
  { message: Schema.String },
) {}

export interface SettingChange {
  readonly scope: "server" | "client";
  readonly key: string;
  /** Undefined clears the key. */
  readonly value: unknown;
}

/** The rule and the write of `KitshnSettingsSync.setOne`. */
const makeSetOne = (
  provider: Pick<KitshnProvider.KitshnProvider["Service"], "state" | "setSettings">,
) =>
  Effect.fn("KitshnSettingsSync.setOne")(function* (change: SettingChange) {
    if (isMachineLocalSetting(change.scope, change.key)) {
      return yield* new KitshnSettingRefused({
        message: `${change.key} belongs to one machine and is not set through kitshn.`,
      });
    }
    const current = yield* provider.state.pipe(Stream.runHead);
    const before = Option.match(current, {
      onNone: () => EMPTY_PART,
      onSome: (state) => machinePart(state.settings),
    });
    const { [change.key]: _old, ...rest } = before[change.scope];
    const next: ScopedSettingValues = {
      ...before,
      [change.scope]: change.value === undefined ? rest : { ...rest, [change.key]: change.value },
    };
    yield* provider
      .setSettings(next)
      .pipe(Effect.mapError((error) => new KitshnSettingRefused({ message: error.message })));
  });

export class KitshnSettingsSync extends Context.Service<
  KitshnSettingsSync,
  {
    /** Applies this machine's part of the settings for the life of the server. Never fails. */
    readonly run: Effect.Effect<void>;
    /** What a client needs of the kitshn connection, then each change (`machineMap.subscribe`). */
    readonly clientState: Stream.Stream<MachineMapClientState>;
    /** MM-411: kitshn 3 has no shared part, so the change always stays a bulk edit. */
    readonly share: Effect.Effect<MachineMapShareSettingsResult>;
    /** Sets or clears one key of this machine's part. */
    readonly setOne: (change: SettingChange) => Effect.Effect<void, KitshnSettingRefused>;
  }
>()("t3/fork/kitshn/KitshnSettingsSync") {}

const make = Effect.gen(function* () {
  const provider = yield* KitshnProvider.KitshnProvider;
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

  /** `previous`: the server values that applied before; at start, `values` itself. */
  const applyServerSettings = Effect.fn("KitshnSettingsSync.applyServerSettings")(function* (
    values: SettingValues,
    previous: SettingValues | null,
  ) {
    const current = yield* reportedServerSettings(yield* settings.getSettings);
    const changed: Record<string, unknown> = {};
    const changedThemeSettings: Record<string, unknown> = {};
    const skipped: Array<string> = [];
    for (const [key, value] of Object.entries(values)) {
      if (key === KEYBINDINGS_SETTING_KEY) continue;
      if (THEME_SETTING_KEYS.has(key)) {
        if (stableStringify(current[key]) !== stableStringify(value)) {
          changedThemeSettings[key] = value;
        }
        continue;
      }
      if (isMachineLocalSetting("server", key) || !Object.hasOwn(ServerSettingsPatch.fields, key)) {
        skipped.push(key);
        continue;
      }
      if (stableStringify(current[key]) === stableStringify(value)) continue;
      // One bad value must not block the others.
      const valid = yield* decodePatch({ [key]: value }).pipe(Effect.isSuccess);
      if (valid) changed[key] = value;
      else skipped.push(key);
    }
    if (skipped.length > 0) {
      yield* Effect.logWarning("kitshn settings: skipped settings that do not apply here.", {
        keys: skipped,
      });
    }
    yield* applyKeybindingSettings({
      keybindingsPath: config.keybindingsConfigPath,
      values,
      previous,
      current,
    });
    if (Object.keys(changed).length > 0) {
      yield* settings.updateSettings(yield* decodePatch(changed));
    }
    // After the patch: `t3 theme set` merges into the settings file that the patch wrote.
    yield* applyThemeSettings({
      settingsPath: config.settingsPath,
      themesDir: config.environmentThemesDir,
      changed: changedThemeSettings,
      current,
    });
  });

  // Before kitshn answered, there is no state, so the settings of this server stay as they are.
  const effective = provider.state.pipe(
    Stream.filter((state) => state.settings !== null),
    Stream.map((state) => machinePart(state.settings)),
    Stream.changesWith((left, right) => stableStringify(left) === stableStringify(right)),
  );

  const run: KitshnSettingsSync["Service"]["run"] = Effect.gen(function* () {
    let previous: SettingValues | null = null;
    yield* effective.pipe(
      Stream.runForEach((values) =>
        applyServerSettings(values.server, previous ?? values.server).pipe(
          Effect.tap(() =>
            Effect.sync(() => {
              previous = values.server;
            }),
          ),
          Effect.catchCause((cause) =>
            Effect.logWarning("kitshn settings: could not apply the settings.", {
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
      Effect.all([grants.active, grants.machine, provider.linkSocket]).pipe(
        Effect.map(([joined, machine, linkSocket]): MachineMapClientState => ({
          joined,
          machine,
          settings: machinePart(state.settings),
          circle: null,
          writesTo: null,
          // kitshn 3 has no circles, so every session writes like the owner.
          owner: true,
          circles: [],
          connection: {
            status: connection.status,
            detail: connection.detail,
            reachedMachines: new Set(state.peers.map((peer) => peer.machineId)).size,
            linkProxy: linkSocket !== null,
            cardError: state.cardError,
          },
        })),
      ),
    ),
    Stream.changesWith((left, right) => stableStringify(left) === stableStringify(right)),
  );

  return KitshnSettingsSync.of({
    run,
    clientState,
    share: Effect.succeed({ shared: false }),
    setOne: makeSetOne(provider),
  });
});

export const layer = Layer.effect(KitshnSettingsSync, make);
