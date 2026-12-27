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
import { applyKeybindingSettings, withSyncedKeybindings } from "../machineMap/keybindingSync.ts";
import {
  applyThemeSettings,
  THEME_SETTING_KEYS,
  withSharedThemes,
} from "../machineMap/themeSync.ts";
import * as KitshnConnection from "./KitshnConnection.ts";
import * as KitshnGrants from "./KitshnGrants.ts";
import * as KitshnProvider from "./KitshnProvider.ts";

const decodePatch = Schema.decodeUnknownEffect(ServerSettingsPatch);
const CLIENT_STATE_REFRESH = Duration.seconds(30);

/**
 * The server settings of both parts as they last applied here; null for a part that never came. A
 * value applies once per change in kitshn, also over a restart. When both sides changed, kitshn wins.
 */
const AppliedParts = Schema.Struct({
  shared: Schema.NullOr(SettingValues),
  machine: Schema.NullOr(SettingValues),
});
type AppliedParts = typeof AppliedParts.Type;
const NOTHING_APPLIED: AppliedParts = { shared: null, machine: null };
const APPLIED_FILE = "kitshn-applied-settings.json";
const AppliedPartsJson = Schema.fromJsonString(AppliedParts);
const decodeApplied = Schema.decodeEffect(AppliedPartsJson);
const encodeApplied = Schema.encodeEffect(AppliedPartsJson);
const overlay = ({ shared, machine }: AppliedParts): SettingValues => ({ ...shared, ...machine });
const without = (part: SettingValues | null, keys: ReadonlySet<string>) =>
  part && Object.fromEntries(Object.entries(part).filter(([key]) => !keys.has(key)));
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

  /** Applies what differs from `previous`, and returns the keys that could not apply. */
  const applyServerSettings = Effect.fn("KitshnSettingsSync.applyServerSettings")(function* (
    values: SettingValues,
    previous: SettingValues,
    previousKeybindings: SettingValues,
  ) {
    const current = yield* reportedServerSettings(yield* settings.getSettings);
    const changed: Record<string, unknown> = {};
    const changedThemeSettings: Record<string, unknown> = {};
    const skipped: Array<string> = [];
    for (const [key, value] of Object.entries(values)) {
      if (key === KEYBINDINGS_SETTING_KEY) continue;
      if (Object.hasOwn(previous, key) && stableStringify(previous[key]) === stableStringify(value))
        continue;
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
    const due = new Set(skipped);
    const keybindingsApplied = yield* applyKeybindingSettings({
      keybindingsPath: config.keybindingsConfigPath,
      values,
      previous: previousKeybindings,
      current,
    });
    if (!keybindingsApplied) due.add(KEYBINDINGS_SETTING_KEY);
    if (Object.keys(changed).length > 0) {
      yield* decodePatch(changed).pipe(
        Effect.flatMap(settings.updateSettings),
        Effect.catch((error) => {
          for (const key of Object.keys(changed)) due.add(key);
          return Effect.logWarning("kitshn settings: could not save the settings.", {
            cause: error.message,
          });
        }),
      );
    }
    // After the patch: `t3 theme set` merges into the settings file that the patch wrote.
    const dueThemes = yield* applyThemeSettings({
      settingsPath: config.settingsPath,
      themesDir: config.environmentThemesDir,
      changed: changedThemeSettings,
      current,
    });
    for (const key of dueThemes) due.add(key);
    return due;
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

  // Before kitshn answered, there is no state, so the settings of this server stay as they are.
  const pushedParts = provider.state.pipe(
    Stream.map((state): AppliedParts => ({
      shared:
        state.sharedSettings === null
          ? null
          : KitshnProvider.settingsPart(state.sharedSettings).server,
      // The card id comes with the machine part, so with it, no settings means an empty part.
      machine:
        state.settings === null && state.appCardId === null
          ? null
          : KitshnProvider.settingsPart(state.settings).server,
    })),
    Stream.filter((parts) => parts.shared !== null || parts.machine !== null),
    Stream.changesWith((left, right) => stableStringify(left) === stableStringify(right)),
  );

  const run: KitshnSettingsSync["Service"]["run"] = Effect.gen(function* () {
    const stored = yield* readApplied;
    let applied = stored ?? NOTHING_APPLIED;
    // Without a record, a file that already syncs can hold local changes, so the next change in
    // kitshn is the first that replaces it.
    const keepFile =
      stored === null &&
      (yield* settings.getSettings.pipe(
        Effect.map((current) => current.keybindingSync),
        Effect.orElseSucceed(() => true),
      ));
    yield* pushedParts.pipe(
      Stream.runForEach((pushed) =>
        Effect.gen(function* () {
          // kitshn pushes one part after the other. A part that is not here yet is no change.
          const next: AppliedParts = {
            shared: pushed.shared ?? applied.shared,
            machine: pushed.machine ?? applied.machine,
          };
          const values = overlay(next);
          const previous = overlay(applied);
          const firstPart =
            (applied.shared === null && next.shared !== null) ||
            (applied.machine === null && next.machine !== null);
          const due = yield* applyServerSettings(
            values,
            previous,
            keepFile && firstPart ? values : previous,
          );
          const before = stableStringify(applied);
          applied = { shared: without(next.shared, due), machine: without(next.machine, due) };
          if (stableStringify(applied) === before) return;
          yield* writeFileStringAtomically({
            filePath: appliedPath,
            contents: yield* encodeApplied(applied),
          });
        }).pipe(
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
