/**
 * Fork: the T3 server as the kitshn v3 plugin `t3`, the only way this server joins other machines.
 * The server connects to the plugin socket of the machine's kitshn daemon, registers its ops, and
 * keeps one T3 card (`external:t3`). A missing daemon or a refusal only logs, and the server tries
 * again later; without kitshn the server behaves as upstream.
 */
import {
  type MachineCommandInput,
  ScopedSettingValues,
  SettingScope,
  T3_CARD_CAPABILITY,
} from "@t3tools/contracts/machineMap";
import { StorageRetentionMode } from "@t3tools/contracts/forkStorageCleanup";
import { TrimmedNonEmptyString } from "@t3tools/contracts/baseSchemas";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { stableStringify } from "@t3tools/shared/relaySigning";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FiberHandle from "effect/FiberHandle";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Predicate from "effect/Predicate";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import type * as Socket from "effect/socket/Socket";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

import * as ServerConfig from "../../config.ts";
import * as ServerEnvironment from "../../environment/ServerEnvironment.ts";
import * as ServerSettings from "../../serverSettings.ts";
import * as BackgroundNetwork from "../BackgroundNetwork.ts";
import { ForkUpdateChannel } from "../forkReleases.ts";
import * as ForkUpdates from "../ForkUpdates.ts";
import * as MachineHost from "../machineMap/MachineHost.ts";
import { redactSecretsInText } from "../redactUrlSecrets.ts";
import * as KitshnConnection from "./KitshnConnection.ts";
import { settingChangeProblem } from "./kitshnSettingRules.ts";
import * as ManagedPolicy from "../../policy/ManagedPolicy.ts";
import * as StorageCleanup from "../../storageCleanup.ts";
import {
  lockedSettingProblem,
  previewStorageRetention,
  runStorageRetention,
  storageRetentionStatus,
} from "../storageRetentionOps.ts";

/** The switch that keeps this server off kitshn. */
const KITSHN_SWITCH_ENV = "T3CODE_KITSHN";
/** The daemon's own override of the plugin socket path. */
const PLUGINS_SOCKET_ENV = "KITSHN_PLUGINS_SOCKET";

// A daemon restart closes the socket for about 1.2 s. T3 keeps what the closed connection said this
// long and tries again often, so a restart does not show.
const RESTART_HOLD = Duration.seconds(10);
const RETRY_IN_HOLD = Duration.millis(250);
// T3 comes back at once after a close, but a daemon that drops each connection gets one a second.
const REGISTER_SPACING_MS = 1000;
const RETRY_FIRST = Duration.seconds(5);
const RETRY_CAP = Duration.seconds(30);
// The push of a new revision follows the answer of its write at once. The next write waits this long.
const REVISION_LIMIT = Duration.seconds(10);
// The card name follows the environment name; reading it this often is cheap, and kitshn gets the
// card again only when it changed.
const CARD_POLL = Duration.seconds(15);
// kitshn waits 10 minutes for a machine op; the answer must reach it before that.
const OP_LIMIT = Duration.minutes(9);
const MAX_OP_OUTPUT_LENGTH = 64 * 1024;
// Time for the result line to reach the daemon before the process ends.
const RESTART_FLUSH = Duration.millis(500);

/** The kitshn ops of this server that run a command of MachineHost. */
const COMMANDS = [
  { op: "t3.restart_server", input: { _tag: "restartServer" } },
  { op: "t3.install_update", input: { _tag: "installUpdate", whenIdle: true } },
  { op: "t3.stop_all_agents", input: { _tag: "stopAllAgents" } },
  { op: "t3.pause_scheduled_tasks", input: { _tag: "pauseScheduledTasks" } },
  // Turns on only the tasks that the pause turned off.
  { op: "t3.resume_scheduled_tasks", input: { _tag: "resumeScheduledTasks" } },
  { op: "t3.collect_diagnostics", input: { _tag: "collectDiagnostics" } },
] as const satisfies ReadonlyArray<{ readonly op: string; readonly input: MachineCommandInput }>;
type KitshnCommand = (typeof COMMANDS)[number];

/** The owner picks the release feed of this machine: `kitshn op t3.set_update_channel`. */
const SET_UPDATE_CHANNEL_OP = "t3.set_update_channel";
const UpdateChannelInput = Schema.Struct({ channel: ForkUpdateChannel });
const decodeUpdateChannelInput = Schema.decodeUnknownOption(UpdateChannelInput);

/** K-709: `kitshn op t3.set_setting` sets or clears one key of this machine's settings part. */
const SET_SETTING_OP = "t3.set_setting";
/**
 * The same change in the shared part, for every machine. Its own op, so an approval or a grant of
 * `t3.set_setting` for one machine never covers it.
 */
const SET_SHARED_SETTING_OP = "t3.set_shared_setting";
// kitshn shows an approver this text and hides the value. It shows that the input has a value.
const SET_SHARED_SETTING_ASK = {
  text: "Change the T3 {scope} setting {key} on all machines, through {card}. Without a value, this removes the shared value",
};
const SetSettingInput = Schema.Struct({
  scope: SettingScope,
  key: TrimmedNonEmptyString,
  /** Omitted: the key goes from the part. */
  value: Schema.optionalKey(Schema.Unknown),
});
const decodeSetSettingInput = Schema.decodeUnknownOption(SetSettingInput);
const SET_SETTING_USAGE =
  'The input is {"cardId": "<T3 card>", "scope": "server" | "client", "key": "<top-level settings key>", "value"?: <value>}. No value clears the key.';

/**
 * Fork history retention for agents: the same StorageCleanup calls as Settings > Maintenance.
 * The status op reads (level view); the run op changes stored history (level control) and runs
 * only with `confirm: true`, so a call without it is a dry run.
 */
const STORAGE_RETENTION_STATUS_OP = "t3.storage_retention_status";
const STORAGE_RETENTION_RUN_OP = "t3.storage_retention_run";
const StorageRetentionStatusInput = Schema.Struct({
  mode: Schema.optionalKey(StorageRetentionMode),
});
const StorageRetentionRunInput = Schema.Struct({
  mode: StorageRetentionMode,
  confirm: Schema.optionalKey(Schema.Boolean),
});
const decodeStorageRetentionStatusInput = Schema.decodeUnknownOption(StorageRetentionStatusInput);
const decodeStorageRetentionRunInput = Schema.decodeUnknownOption(StorageRetentionRunInput);
const STORAGE_RETENTION_USAGE =
  'The input is {"cardId": "<T3 card>", "mode": "configured" | "clear-all"} for status, plus "confirm": true to run.';

const decodeSettingsPart = Schema.decodeUnknownOption(ScopedSettingValues);
const EMPTY_SETTINGS_PART: ScopedSettingValues = { server: {}, client: {} };

/** One part of the settings in a plugin state. A part that does not decode is empty. */
export const settingsPart = (settings: unknown): ScopedSettingValues =>
  Option.getOrElse(decodeSettingsPart(settings), () => EMPTY_SETTINGS_PART);

/** The part with `key` of `scope` set to `value`, or without `key` when `value` is undefined. */
const withSetting = (
  part: ScopedSettingValues,
  input: typeof SetSettingInput.Type,
): ScopedSettingValues => {
  const { [input.key]: _old, ...rest } = part[input.scope];
  return {
    ...part,
    [input.scope]: input.value === undefined ? rest : { ...rest, [input.key]: input.value },
  };
};

/**
 * What T3 keeps in its machine plugin state (`<placeId>/t3`). kitshn stores it and never reads it.
 */
const PluginState = Schema.Struct({
  appCardId: Schema.NullOr(Schema.String),
  /** This machine's part of the T3 settings, as `KitshnSettingsSync` writes it. */
  settings: Schema.NullOr(Schema.Unknown),
  updateChannel: ForkUpdateChannel,
});
type PluginState = typeof PluginState.Type;
const EMPTY_PLUGIN_STATE: PluginState = {
  appCardId: null,
  settings: null,
  updateChannel: "nightly",
};

/** What T3 keeps in its shared plugin state (`t3`): the same value for every machine. */
const SharedState = Schema.Struct({
  /** The shared part of the T3 settings. Each machine applies its own part over it. */
  settings: Schema.NullOr(Schema.Unknown),
});
type SharedState = typeof SharedState.Type;
const EMPTY_SHARED_STATE: SharedState = { settings: null };

const decodePluginState = Schema.decodeUnknownOption(PluginState);
const decodeSharedState = Schema.decodeUnknownOption(SharedState);
const decodeCreatedCard = Schema.decodeUnknownOption(Schema.Struct({ cardId: Schema.String }));

/** A plugin state as kitshn last pushed it, and its revision. */
interface Stored<A> {
  readonly value: A;
  readonly rev: string | null;
  /** T3 wrote `value`, and kitshn did not push its revision yet. */
  readonly awaitsRev?: true;
}

/** The longest DNS label, less the `t3-` prefix of the site hostname. */
const MAX_SITE_LABEL_LENGTH = 60;

/** The suffix of the label of the second hostname, for MCP OAuth clients (`kitshnMcpOAuthAddress`). */
const MCP_LABEL_SUFFIX = "-mcp";

/**
 * The DNS label of a machine name: lowercase letters and digits, with one `-` for each run of
 * other characters. Empty when the name has no letter or digit.
 */
export const siteLabel = (name: string, maxLength = MAX_SITE_LABEL_LENGTH): string => {
  let label = "";
  for (const character of name.toLowerCase()) {
    const plain = (character >= "a" && character <= "z") || (character >= "0" && character <= "9");
    if (plain) label += character;
    else if (label !== "" && !label.endsWith("-")) label += "-";
  }
  const cut = label.slice(0, maxLength);
  return cut.endsWith("-") ? cut.slice(0, -1) : cut;
};

/**
 * The hostname of the T3 site of this machine: `t3-<machine name>.<zone>`, as with kitshn 2.
 * Known limit: two machines with the same name get the same hostname, and kitshn keeps only the
 * first exposure. Revisit when kitshn names a hostname for a plugin card.
 */
export const siteHostname = (
  machine: {
    readonly machineName: string;
    readonly machineId: string;
    readonly zone: string;
  },
  /** `mcp`: the second hostname, `t3-<machine name>-mcp.<zone>`, for MCP OAuth clients. */
  purpose: "site" | "mcp" = "site",
): string => {
  const suffix = purpose === "mcp" ? MCP_LABEL_SUFFIX : "";
  const maxLength = MAX_SITE_LABEL_LENGTH - suffix.length;
  const label =
    siteLabel(machine.machineName, maxLength) || siteLabel(machine.machineId, maxLength);
  return `t3-${label}${suffix}.${machine.zone}`;
};

/** The connection of this server to the kitshn daemon, for Settings and agents. */
export type KitshnConnectionStatus =
  | { readonly status: "off"; readonly detail: string }
  | { readonly status: "connecting"; readonly detail: string | null }
  | { readonly status: "registered"; readonly detail: null };

/** What kitshn keeps for this server and says about it. */
export interface KitshnProviderState {
  /** The id of this machine's `place` card; null before the first registered connection. */
  readonly machineId: string | null;
  readonly appCardId: string | null;
  /** Why kitshn refused the app card, or null. */
  readonly cardError: string | null;
  /** This machine's part of the T3 settings, undecoded; null when none is stored. */
  readonly settings: unknown;
  /** The shared part of the T3 settings, undecoded; null when none is stored. */
  readonly sharedSettings: unknown;
  /** Path A: the cards of other machines that this machine reaches. */
  readonly peers: ReadonlyArray<KitshnConnection.Peer>;
}

/**
 * What this connection said of the T3 settings. A missing field did not arrive yet; null is an
 * empty part. `machineId` is random for each join, so it also tells two workspaces apart.
 */
export interface KitshnSettingsParts {
  readonly machineId?: string;
  readonly settings?: unknown;
  readonly sharedSettings?: unknown;
}

export class KitshnProvider extends Context.Service<
  KitshnProvider,
  {
    /** Connects to kitshn for the life of the server, and again after each close. Never fails. */
    readonly run: Effect.Effect<void>;
    /** The last state from kitshn, then each change. */
    readonly state: Stream.Stream<KitshnProviderState>;
    /** The settings parts of this connection, then each change, and again at each card poll. */
    readonly settingsParts: Stream.Stream<KitshnSettingsParts>;
    /** Path A: the link proxy of `KitshnConnection.current`, or null. */
    readonly linkSocket: Effect.Effect<string | null>;
    /** `KitshnConnection.settled`: a call reads `state` and `linkSocket` after it. */
    readonly settled: Effect.Effect<void>;
    /** The connection now, then each change. */
    readonly connection: Stream.Stream<KitshnConnectionStatus>;
    /**
     * Changes the shared part of the T3 settings, from its last pushed value. Before the first
     * push, `current` is empty. The same object back writes nothing.
     */
    readonly updateSharedSettings: (
      update: (current: ScopedSettingValues, hasArrived: boolean) => ScopedSettingValues,
    ) => Effect.Effect<void, KitshnConnection.KitshnRequestError>;
  }
>()("t3/fork/kitshn/KitshnProvider") {}

/** The connection detail while "Block background network contact" holds kitshn back. */
const BACKGROUND_NETWORK_OFF = 'turned off by "Block background network contact"';

/** Why this server does not speak for the machine, or none. */
const kitshnOff = (input: {
  readonly devUrl: URL | undefined;
  readonly env: Readonly<Record<string, string | undefined>>;
}): string | undefined => {
  // A dev server would replace the machine's installed T3 as the plugin `t3`.
  if (input.devUrl !== undefined) return "a dev server does not register with kitshn";
  return input.env[KITSHN_SWITCH_ENV]?.trim().toLowerCase() === "off"
    ? `turned off by ${KITSHN_SWITCH_ENV}=off`
    : undefined;
};

/** The plugin socket of the daemon of this user, as the daemon names it (kitshn `main.ts`). */
const pluginsSocketPath = (input: {
  readonly platform: NodeJS.Platform;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly home: string;
  readonly join: (...parts: ReadonlyArray<string>) => string;
}): string => {
  const given = input.env[PLUGINS_SOCKET_ENV];
  if (given !== undefined && given !== "") return given;
  if (input.platform === "win32") return "\\\\.\\pipe\\kitshn-plugins";
  if (input.platform === "darwin") {
    return input.join(input.home, "Library", "Application Support", "kitshn", "plugins.sock");
  }
  const data = input.env.XDG_DATA_HOME || input.join(input.home, ".local", "share");
  return input.join(data, "kitshn", "plugins.sock");
};

/**
 * True when the socket file exists but its mode refuses this OS user: a socket of another OS user
 * refuses T3 unless T3 is in the socket's group.
 */
const isAccessDenied = (error: Socket.SocketError): boolean =>
  error.reason._tag === "SocketOpenError" &&
  Predicate.hasProperty(error.reason.cause, "code") &&
  error.reason.cause.code === "EACCES";

const CUT_NOTE = "\n[cut at 64 KiB]";
// MachineHost redacts the diagnostics at the source.
const opOutput = (outcome: MachineHost.CommandOutcome): KitshnConnection.OpResult => {
  const text = outcome.ok
    ? JSON.stringify(outcome.result ?? null, null, 2)
    : redactSecretsInText(outcome.error ?? "The command failed.");
  const cut =
    text.length <= MAX_OP_OUTPUT_LENGTH
      ? text
      : text.slice(0, MAX_OP_OUTPUT_LENGTH - CUT_NOTE.length) + CUT_NOTE;
  return outcome.ok ? { ok: true, data: cut } : { ok: false, error: cut };
};

const make = Effect.gen(function* () {
  const kitshn = yield* KitshnConnection.KitshnConnection;
  const host = yield* MachineHost.MachineHost;
  const forkUpdates = yield* ForkUpdates.ForkUpdates;
  const environment = yield* ServerEnvironment.ServerEnvironment;
  const config = yield* ServerConfig.ServerConfig;
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  // The server and its tests provide it; kitshn checks a locked setting against it up front.
  const policy = Option.getOrUndefined(yield* Effect.serviceOption(ManagedPolicy.ManagedPolicy));
  const path = yield* Path.Path;
  const serviceScope = yield* Effect.scope;
  const env = yield* HostProcess.Environment;
  const off = kitshnOff({ devUrl: config.devUrl, env });
  const backgroundNetwork = yield* BackgroundNetwork.make;
  const socketPath = pluginsSocketPath({
    platform: yield* HostProcess.Platform,
    env,
    home: yield* HostProcess.HomeDirectory,
    join: path.join,
  });
  const providerState = yield* SubscriptionRef.make<KitshnProviderState>({
    machineId: null,
    appCardId: null,
    cardError: null,
    settings: null,
    sharedSettings: null,
    peers: [],
  });
  /** The plugin states as kitshn last pushed them; null before the first push. */
  const pluginState = yield* SubscriptionRef.make<Stored<PluginState> | null>(null);
  const sharedState = yield* SubscriptionRef.make<Stored<SharedState> | null>(null);
  const settingsParts = yield* SubscriptionRef.make<KitshnSettingsParts>({});
  /** The plugin states that this connection pushed, readable or not. */
  const pushedStates = new Set<KitshnConnection.StateScope>();
  const connection = yield* SubscriptionRef.make<KitshnConnectionStatus>({
    status: "connecting",
    detail: null,
  });
  // One write of the plugin state at a time, so each write starts from the last one.
  const stateWrites = yield* Semaphore.make(1);

  const commands: ReadonlyArray<KitshnCommand> = COMMANDS.filter((command) =>
    host.supportedCommands({ desktopConnected: false }).includes(command.input._tag),
  );
  const ops = [
    ...[
      ...commands.map(({ op }) => op),
      SET_UPDATE_CHANNEL_OP,
      SET_SETTING_OP,
      STORAGE_RETENTION_RUN_OP,
    ].map((name) => ({
      name,
      mode: "call" as const,
      // Like the v2 app card (K-719), the server commands need the owner's level.
      level: "control" as const,
    })),
    {
      name: SET_SHARED_SETTING_OP,
      mode: "call" as const,
      level: "control" as const,
      ask: SET_SHARED_SETTING_ASK,
    },
    // Reads settings, the last run and a dry run; changes nothing.
    { name: STORAGE_RETENTION_STATUS_OP, mode: "call" as const, level: "view" as const },
  ];

  const storageRetentionOp = Effect.fn("KitshnProvider.storageRetentionOp")(function* (
    op: string,
    input: unknown,
  ) {
    // StorageCleanup starts after this provider; at op time the server has it.
    const cleanup = yield* Effect.serviceOption(StorageCleanup.StorageCleanup);
    if (Option.isNone(cleanup)) {
      return { ok: false, error: "Storage cleanup is not running on this server." } as const;
    }
    if (op === STORAGE_RETENTION_STATUS_OP) {
      const status = decodeStorageRetentionStatusInput(input);
      if (Option.isNone(status)) return { ok: false, error: STORAGE_RETENTION_USAGE } as const;
      const settings = yield* serverSettings.getSettings;
      return {
        ok: true,
        data: yield* storageRetentionStatus(
          cleanup.value,
          settings,
          policy,
          status.value.mode ?? "configured",
        ),
      } as const;
    }
    const run = decodeStorageRetentionRunInput(input);
    if (Option.isNone(run)) return { ok: false, error: STORAGE_RETENTION_USAGE } as const;
    if (run.value.confirm !== true) {
      return {
        ok: true,
        data: {
          ran: false,
          note: 'Nothing ran. Read the preview, then send the same input with "confirm": true.',
          preview: yield* previewStorageRetention(cleanup.value, policy, run.value.mode),
        },
      } as const;
    }
    return {
      ok: true,
      data: {
        ran: true,
        report: yield* runStorageRetention(cleanup.value, policy, run.value.mode),
      },
    } as const;
  });

  /** Stores `value` when kitshn still has `rev`. kitshn answers first and pushes the new revision after. */
  const storeState = Effect.fnUntraced(function* <A>(
    scope: KitshnConnection.StateScope,
    stored: SubscriptionRef.SubscriptionRef<Stored<A> | null>,
    value: A,
    rev: string | null,
  ) {
    yield* kitshn.request({ type: "state-set", blob: value, expectedRev: rev, scope });
    // The push can be here before the answer is read.
    yield* SubscriptionRef.update(stored, (now) =>
      (now?.rev ?? null) === rev ? { value, rev, awaitsRev: true as const } : now,
    );
  });
  /**
   * Writes one plugin state with `update`, from the last pushed state. With no push yet, the
   * write expects no stored state, so it never replaces a state that T3 did not read.
   */
  const writeState = <A>(
    scope: KitshnConnection.StateScope,
    stored: SubscriptionRef.SubscriptionRef<Stored<A> | null>,
    empty: A,
    update: (current: A) => A,
  ) =>
    stateWrites.withPermit(
      Effect.gen(function* () {
        yield* kitshn.settled;
        const current = yield* SubscriptionRef.changes(stored).pipe(
          Stream.filter((state) => state?.awaitsRev !== true),
          Stream.runHead,
          Effect.timeoutOption(REVISION_LIMIT),
          Effect.map(Option.flatten),
        );
        if (Option.isNone(current)) {
          return yield* new KitshnConnection.KitshnRequestError({
            message:
              "kitshn did not confirm the change before this one in time, so nothing changed. Try again.",
          });
        }
        const { value, rev } = current.value ?? { value: empty, rev: null };
        const next = update(value);
        if (next !== value) yield* storeState(scope, stored, next, rev);
      }),
    );
  const writePluginState = (update: (current: PluginState) => PluginState) =>
    writeState("machine", pluginState, EMPTY_PLUGIN_STATE, update);
  const updateSharedSettings = Effect.fn("KitshnProvider.updateSharedSettings")(function* (
    update: (current: ScopedSettingValues, hasArrived: boolean) => ScopedSettingValues,
  ) {
    yield* writeState("shared", sharedState, EMPTY_SHARED_STATE, (current) => {
      const part = settingsPart(current.settings);
      const next = update(part, current !== EMPTY_SHARED_STATE);
      return next === part ? current : { ...current, settings: next };
    });
  });

  /**
   * kitshn says nothing about a state that nobody stored. So T3 stores an empty one, which kitshn
   * refuses when there is one.
   */
  const claimWarnings = new Set<string>();
  const claimState = <A>(
    scope: KitshnConnection.StateScope,
    stored: SubscriptionRef.SubscriptionRef<Stored<A> | null>,
    empty: A,
  ) =>
    stateWrites
      .withPermit(
        Effect.suspend(() =>
          pushedStates.has(scope) ? Effect.void : storeState(scope, stored, empty, null),
        ),
      )
      .pipe(
        Effect.catch(({ message }) => {
          const text = `kitshn provider: no empty ${scope} state stored, so the settings from kitshn do not apply here yet: ${message}`;
          // kitshn gives a revision conflict no code. It means that the state exists and comes.
          if (message.includes("is at revision") || claimWarnings.has(text)) {
            return Effect.logDebug(text);
          }
          claimWarnings.add(text);
          return Effect.logWarning(text);
        }),
      );
  const claims = yield* Semaphore.make(1);
  const settingsTick = Effect.all(
    [
      // On its own, so a slow answer never holds the card back.
      claimState("machine", pluginState, EMPTY_PLUGIN_STATE).pipe(
        Effect.andThen(claimState("shared", sharedState, EMPTY_SHARED_STATE)),
        claims.withPermitsIfAvailable(1),
        Effect.forkScoped,
      ),
      SubscriptionRef.update(settingsParts, (parts) => parts),
    ],
    { discard: true },
  );

  const appCard = Effect.gen(function* () {
    const descriptor = yield* environment.getDescriptor;
    return {
      name: `T3 on ${descriptor.label}`.slice(0, 80),
      config: { status: "running", version: descriptor.serverVersion },
    };
  });

  /**
   * The T3 site, plus the `kitshnMcpOAuthAddress` hostname when on. `expose` sends the whole list.
   * Only the later exposures-changed push confirms which hostnames Kitshn accepted.
   */
  const syncSite = () => {
    let sent = "";
    return Effect.fn("KitshnProvider.syncSite")(function* (
      cardId: string,
      // The machine of the card config just sent, so the site never runs ahead of its address.
      registered: KitshnConnection.Registered,
    ) {
      // The port is 0 only before the server listens.
      if (registered.zone === null || config.port === 0) return;
      const named = { ...registered, zone: registered.zone };
      const hostname = siteHostname(named);
      const settings = yield* serverSettings.getSettings.pipe(Effect.option);
      // Settings that cannot be read keep the exposures as they are; the next poll reads again.
      if (Option.isNone(settings)) return;
      const exposure = (host: string): KitshnConnection.TunnelExposure => ({
        kind: "tunnel",
        cardId,
        hostname: host,
        service: { kind: "port", port: config.port },
      });
      const exposures = settings.value.kitshnMcpOAuthAddress
        ? [exposure(hostname), exposure(siteHostname(named, "mcp"))]
        : [exposure(hostname)];
      if (stableStringify(exposures) === sent) return;
      const exposed = yield* kitshn.request({ type: "expose", exposures }).pipe(Effect.result);
      if (exposed._tag === "Failure") {
        // A new card reaches the grant table of the daemon a moment later; the next poll retries.
        return yield* Effect.logInfo(`kitshn provider: no T3 site yet: ${exposed.failure.message}`);
      }
      sent = stableStringify(exposures);
      yield* kitshn.setSiteOrigin(
        `https://${hostname}`,
        exposures[1] && `https://${exposures[1].hostname}`,
      );
    });
  };

  /**
   * Keeps one T3 card on this machine: it creates the card once and keeps its id in the plugin
   * state, then sends its name and `external:t3` config again when they changed. The card is a
   * bare plugin card: it stays in Private on this machine and is not public (kitshn
   * `docs/v3/architecture.md` §1.4).
   */
  const syncAppCard = (machine: Effect.Effect<KitshnConnection.Registered>) => {
    let sentCard = "";
    let site = syncSite();
    return Effect.gen(function* () {
      const registered = yield* machine;
      // kitshn gives peers the `address` of the card config before any exposure hostname, so a
      // second exposure never becomes the peer address.
      const address =
        registered.zone === null
          ? {}
          : { address: siteHostname({ ...registered, zone: registered.zone }) };
      const { name, config } = yield* appCard;
      const card = { name, config: { ...config, ...address } };
      const known = (yield* SubscriptionRef.get(pluginState))?.value.appCardId ?? null;
      if (known !== null) {
        if (stableStringify(card) === sentCard) return yield* site(known, registered);
        const updated = yield* kitshn
          .request({
            type: "call-op",
            op: "card.set_capability",
            input: { cardId: known, capability: T3_CARD_CAPABILITY, config: card.config },
          })
          .pipe(
            Effect.andThen(
              kitshn.request({
                type: "call-op",
                op: "card.set_data",
                input: { cardId: known, name: card.name },
              }),
            ),
            Effect.result,
          );
        if (updated._tag === "Success") {
          sentCard = stableStringify(card);
          yield* SubscriptionRef.update(providerState, (state) => ({
            ...state,
            appCardId: known,
            cardError: null,
          }));
          return yield* site(known, registered);
        }
        if (updated.failure.code !== "not-found") {
          return yield* SubscriptionRef.update(providerState, (state) => ({
            ...state,
            appCardId: known,
            cardError: updated.failure.message,
          }));
        }
        // The owner deleted the card on the map: T3 makes a new one.
      }
      const created = yield* kitshn
        .request({
          type: "call-op",
          op: "card.create",
          input: {
            name: card.name,
            roomId: "private",
            placeId: registered.machineId,
            capabilities: { [T3_CARD_CAPABILITY]: card.config },
          },
        })
        .pipe(Effect.result);
      if (created._tag === "Failure") {
        return yield* SubscriptionRef.update(providerState, (state) => ({
          ...state,
          cardError: `kitshn refused the T3 card: ${created.failure.message}`,
        }));
      }
      const cardId = decodeCreatedCard(created.success);
      if (Option.isNone(cardId)) {
        return yield* SubscriptionRef.update(providerState, (state) => ({
          ...state,
          cardError: "kitshn answered card.create without a card id.",
        }));
      }
      const saved = yield* writePluginState((current) => ({
        ...current,
        appCardId: cardId.value.cardId,
      })).pipe(Effect.result);
      if (saved._tag === "Failure") {
        // Another state is stored: drop the new card, and the pushed state names the right one.
        yield* kitshn
          .request({ type: "call-op", op: "card.delete", input: { cardId: cardId.value.cardId } })
          .pipe(Effect.ignore);
        return yield* SubscriptionRef.update(providerState, (state) => ({
          ...state,
          cardError: `T3 could not keep its card id: ${saved.failure.message}`,
        }));
      }
      sentCard = stableStringify(card);
      yield* SubscriptionRef.update(providerState, (state) => ({
        ...state,
        appCardId: cardId.value.cardId,
        cardError: null,
      }));
      yield* site(cardId.value.cardId, registered);
    }).pipe(
      // A bug in one sync must not end the card updates of this connection: the next sync sends
      // the card and the site again, and a sent card clears the error.
      Effect.catchCause((cause) => {
        if (Cause.hasInterrupts(cause)) return Effect.failCause(cause);
        sentCard = "";
        site = syncSite();
        const error = Cause.squash(cause);
        return SubscriptionRef.update(providerState, (state) => ({
          ...state,
          cardError: `T3 could not update its card: ${error instanceof Error ? error.message : String(error)}`,
        })).pipe(
          Effect.andThen(
            Effect.logWarning("kitshn provider: the card sync failed.", { cause: String(cause) }),
          ),
        );
      }),
    );
  };

  const handleOp = Effect.fn("KitshnProvider.handleOp")(function* (
    live: KitshnConnection.Answers,
    event: Extract<KitshnConnection.DaemonEvent, { readonly type: "op" }>,
  ) {
    if (event.op === SET_UPDATE_CHANNEL_OP) {
      const input = decodeUpdateChannelInput(event.input);
      if (Option.isNone(input)) {
        return yield* live.answerOp(event.id, {
          ok: false,
          error: `The input is {"cardId": "<T3 card>", "channel": ${ForkUpdateChannel.literals.map((channel) => `"${channel}"`).join(" | ")}}.`,
        });
      }
      const saved = yield* writePluginState((current) => ({
        ...current,
        updateChannel: input.value.channel,
      })).pipe(Effect.result);
      return yield* live.answerOp(
        event.id,
        saved._tag === "Success"
          ? { ok: true, data: { channel: input.value.channel } }
          : { ok: false, error: saved.failure.message },
      );
    }
    if (event.op === STORAGE_RETENTION_STATUS_OP || event.op === STORAGE_RETENTION_RUN_OP) {
      return yield* live.answerOp(
        event.id,
        yield* storageRetentionOp(event.op, event.input).pipe(
          Effect.catch((error) => Effect.succeed({ ok: false, error: error.message } as const)),
        ),
      );
    }
    if (event.op === SET_SETTING_OP || event.op === SET_SHARED_SETTING_OP) {
      const forAll = event.op === SET_SHARED_SETTING_OP;
      const input = decodeSetSettingInput(event.input);
      if (Option.isNone(input)) {
        return yield* live.answerOp(event.id, { ok: false, error: SET_SETTING_USAGE });
      }
      const { scope, key } = input.value;
      const machinePart = SubscriptionRef.get(pluginState).pipe(
        Effect.map((state) => settingsPart(state?.value.settings)),
      );
      const current = forAll
        ? settingsPart((yield* SubscriptionRef.get(sharedState))?.value.settings)
        : yield* machinePart;
      // The policy check comes first, so a locked key never reaches kitshn.
      const problem =
        (scope === "server" ? lockedSettingProblem(policy, key) : null) ??
        settingChangeProblem(input.value, current[scope], !forAll);
      if (problem !== null) {
        return yield* live.answerOp(event.id, { ok: false, error: problem });
      }
      const saved = yield* (
        forAll
          ? updateSharedSettings((part) => withSetting(part, input.value))
          : writePluginState((state) => ({
              ...state,
              settings: withSetting(settingsPart(state.settings), input.value),
            }))
      ).pipe(Effect.result);
      const note =
        forAll && input.value.value !== undefined && Object.hasOwn((yield* machinePart)[scope], key)
          ? {
              note: `This machine keeps its own ${key}. To use the shared value here, clear it with ${SET_SETTING_OP}.`,
            }
          : {};
      return yield* live.answerOp(
        event.id,
        saved._tag === "Success"
          ? { ok: true, data: { scope, key, ...note } }
          : { ok: false, error: saved.failure.message },
      );
    }
    const command = commands.find((entry) => entry.op === event.op);
    const outcome: MachineHost.CommandOutcome =
      command === undefined
        ? { ok: false, result: null, error: `T3 has no op ${event.op}.` }
        : yield* host.runInput(`kitshn:${event.id}`, command.input).pipe(
            Effect.timeoutOption(OP_LIMIT),
            Effect.map(
              Option.getOrElse((): MachineHost.CommandOutcome => ({
                ok: false,
                result: null,
                error: "The command did not finish before kitshn's limit.",
              })),
            ),
          );
    yield* live.answerOp(event.id, opOutput(outcome));
    // Answer first, then restart. The service scope outlives this connection.
    if (outcome.restartAfterReply === true) {
      yield* Effect.sleep(RESTART_FLUSH).pipe(
        Effect.andThen(host.restartProcess),
        Effect.forkIn(serviceScope),
      );
    }
  });

  const onState = Effect.fn("KitshnProvider.onState")(function* (
    event: Extract<KitshnConnection.DaemonEvent, { readonly type: "state" }>,
  ) {
    pushedStates.add(event.scope ?? "machine");
    if (event.scope === "shared") {
      const shared = decodeSharedState(event.blob);
      if (Option.isNone(shared)) {
        return yield* Effect.logWarning(
          "kitshn provider: the shared T3 state has an unknown shape; T3 keeps its last one.",
        );
      }
      yield* SubscriptionRef.set(sharedState, { value: shared.value, rev: event.rev });
      yield* SubscriptionRef.update(settingsParts, (parts) => ({
        ...parts,
        sharedSettings: shared.value.settings,
      }));
      return yield* SubscriptionRef.update(providerState, (state) => ({
        ...state,
        sharedSettings: shared.value.settings,
      }));
    }
    const decoded = decodePluginState(event.blob);
    if (Option.isNone(decoded)) {
      return yield* Effect.logWarning(
        "kitshn provider: the stored T3 state has an unknown shape; T3 keeps its last one.",
      );
    }
    yield* SubscriptionRef.set(pluginState, { value: decoded.value, rev: event.rev });
    yield* SubscriptionRef.update(settingsParts, (parts) => ({
      ...parts,
      settings: decoded.value.settings,
    }));
    yield* SubscriptionRef.update(providerState, (state) => ({
      ...state,
      appCardId: decoded.value.appCardId,
      settings: decoded.value.settings,
    }));
  });

  /** One plugin socket connection, until it closes. Returns why it ended and how long it was registered. */
  const connectOnce = Effect.fn("KitshnProvider.connectOnce")(
    function* (hold: Effect.Effect<void>) {
      const connectionScope = yield* Effect.scope;
      // The last `machine-changed`: the daemon sends one only after its `register` answer.
      const machineChange = yield* Ref.make<Pick<
        KitshnConnection.Registered,
        "machineName" | "zone"
      > | null>(null);
      // One slot: several changes during one card sync start one more sync.
      const machineChanged = yield* Queue.sliding<void>(1);
      const onEvent = (
        event: KitshnConnection.DaemonEvent,
        answers: KitshnConnection.Answers,
      ): Effect.Effect<void> => {
        switch (event.type) {
          case "op":
            return handleOp(answers, event).pipe(Effect.forkIn(connectionScope), Effect.asVoid);
          case "stream-open":
            return answers.endStream(event.stream, `T3 has no stream op ${event.op}.`);
          case "state":
            return onState(event);
          case "reach-changed":
            return SubscriptionRef.update(providerState, (state) => ({
              ...state,
              peers: event.peers,
            })).pipe(Effect.andThen(kitshn.publish(event)));
          case "machine-changed":
            return Ref.set(machineChange, {
              machineName: event.machineName,
              zone: event.zone,
            }).pipe(
              Effect.andThen(Queue.offer(machineChanged, undefined)),
              Effect.andThen(kitshn.publish(event)),
            );
          default:
            // `grants-changed` and `stream-close` go to their readers.
            return kitshn.publish(event);
        }
      };
      pushedStates.clear();
      yield* SubscriptionRef.set(settingsParts, {});
      const session = yield* KitshnConnection.connectSession(
        socketPath,
        { version: (yield* environment.getDescriptor).serverVersion, ops },
        onEvent,
      );
      yield* SubscriptionRef.update(providerState, (state) => ({
        ...state,
        peers: session.registered.peers,
      }));
      yield* SubscriptionRef.update(settingsParts, (parts) => ({
        ...parts,
        machineId: session.registered.machineId,
      }));
      yield* kitshn.attach(session);
      const registeredAt = yield* Clock.currentTimeMillis;
      yield* SubscriptionRef.update(providerState, (state) => ({
        ...state,
        machineId: session.registered.machineId,
      }));
      yield* SubscriptionRef.set(connection, { status: "registered", detail: null });
      yield* Effect.logInfo("kitshn provider: registered");
      // A change starts the next sync early and never interrupts one, so a new card always
      // reaches the plugin state.
      yield* syncAppCard(
        Ref.get(machineChange).pipe(Effect.map((change) => ({ ...session.registered, ...change }))),
      ).pipe(
        Effect.andThen(settingsTick),
        Effect.andThen(Queue.take(machineChanged).pipe(Effect.timeoutOption(CARD_POLL))),
        Effect.forever,
        Effect.forkScoped,
      );
      const ended = yield* session.closed.pipe(Effect.ensuring(hold));
      const registeredMs = (yield* Clock.currentTimeMillis) - registeredAt;
      return { ended, registeredMs, defect: undefined };
    },
    Effect.scoped,
    Effect.catch((error) =>
      Effect.succeed({
        ended:
          error._tag === "KitshnRequestError"
            ? `kitshn refused the registration: ${error.message}`
            : isAccessDenied(error)
              ? `T3 may not open the kitshn socket at ${socketPath}. ${KitshnConnection.SOCKET_GROUP_HINT}`
              : `no kitshn daemon at ${socketPath}`,
        registeredMs: null,
        defect: undefined,
      }),
    ),
    // A bug must not end the provider for the life of the server: it logs and tries again.
    Effect.catchDefect((defect) =>
      Effect.succeed({
        ended: `T3 failed while it connected to kitshn: ${defect instanceof Error ? defect.message : String(defect)}`,
        registeredMs: null,
        defect,
      }),
    ),
  );

  /** Without a hold: 5, 10, 20 and 30 s. */
  const retryDelay = (failures: number) =>
    Duration.min(Duration.times(RETRY_FIRST, 2 ** Math.min(failures - 1, 10)), RETRY_CAP);

  const connectForever = Effect.gen(function* () {
    let failures = 0;
    let lastEnded: string | null = null;
    const showClosed = Effect.suspend(() =>
      SubscriptionRef.set(connection, { status: "connecting" as const, detail: lastEnded }),
    );
    const isHeld = kitshn.current.pipe(Effect.map((current) => current !== null));
    // Its own timer, so a daemon that takes the socket and answers nothing does not stretch it.
    const holdTimer = yield* FiberHandle.make();
    const hold = kitshn.hold.pipe(
      Effect.andThen(
        FiberHandle.run(
          holdTimer,
          Effect.sleep(RESTART_HOLD).pipe(
            Effect.andThen(kitshn.endHold),
            Effect.andThen(isHeld),
            Effect.flatMap((back) => (back ? Effect.void : showClosed)),
          ),
        ),
      ),
      Effect.asVoid,
    );
    // Kitshn turned off here is no restart: nothing of the connection stays.
    yield* Effect.addFinalizer(() =>
      Effect.all(
        [
          kitshn.attach(null),
          SubscriptionRef.update(providerState, (state) => ({ ...state, peers: [] })),
        ],
        { discard: true },
      ),
    );
    while (true) {
      const { ended, registeredMs, defect } = yield* connectOnce(hold);
      const registered = registeredMs !== null;
      const held = yield* isHeld;
      failures = registered || held ? 0 : failures + 1;
      const delay = registered
        ? Duration.millis(Math.max(0, REGISTER_SPACING_MS - registeredMs))
        : held
          ? RETRY_IN_HOLD
          : retryDelay(failures);
      const message = `kitshn provider: ${ended}. It tries again in ${Duration.format(delay)}.`;
      // A machine without kitshn says the same thing on each try; log it once.
      yield* ended === lastEnded && !registered
        ? Effect.logDebug(message)
        : defect === undefined
          ? Effect.logInfo(message)
          : Effect.logWarning(message, { cause: defect });
      lastEnded = ended;
      if (!held) yield* showClosed;
      yield* Effect.sleep(delay);
    }
  }).pipe(Effect.scoped);

  const run: KitshnProvider["Service"]["run"] = Effect.gen(function* () {
    if (off !== undefined) {
      yield* SubscriptionRef.set(connection, { status: "off", detail: off });
      return yield* Effect.logDebug(`kitshn provider: ${off}`);
    }
    // Blocking kitshn later ends the connection; allowing it again reconnects.
    while (true) {
      if (!(yield* backgroundNetwork.allows("kitshn"))) {
        yield* SubscriptionRef.set(connection, { status: "off", detail: BACKGROUND_NETWORK_OFF });
        yield* backgroundNetwork.awaitAllowed("kitshn");
      }
      yield* Effect.raceFirst(connectForever, backgroundNetwork.awaitBlocked("kitshn"));
    }
  }).pipe(
    Effect.catchCause((cause) =>
      Effect.logWarning("kitshn provider stopped.", { cause: String(cause) }),
    ),
  );

  yield* SubscriptionRef.changes(providerState).pipe(
    Stream.map((state) => state.appCardId),
    Stream.changes,
    Stream.runForEach(kitshn.setAppCardId),
    Effect.forkScoped,
  );
  yield* SubscriptionRef.changes(pluginState).pipe(
    Stream.map((state): ForkUpdateChannel => state?.value.updateChannel ?? "nightly"),
    Stream.changes,
    Stream.runForEach(forkUpdates.setChannel),
    Effect.forkScoped,
  );

  return KitshnProvider.of({
    run,
    state: SubscriptionRef.changes(providerState),
    settingsParts: SubscriptionRef.changes(settingsParts),
    connection: SubscriptionRef.changes(connection),
    linkSocket: kitshn.current.pipe(Effect.map((live) => live?.registered.linkSocket ?? null)),
    settled: kitshn.settled,
    updateSharedSettings,
  });
});

export const layer = Layer.effect(KitshnProvider, make);
