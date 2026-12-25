/**
 * Fork: the accounts of a provider and their groups (docs/fork/features.md, "Accounts"). The page
 * of every client and the agent tool call this service, so both follow the same rules.
 */
import {
  AccountError,
  type AccountAdded,
  type AccountEdit,
  type AccountPlan,
  type AccountSharing,
  type AddAccountInput,
  driverOfInstance,
  editAccountGroups,
  instanceRolloverGroups,
  proposedAccountFolder,
} from "@t3tools/contracts/forkInstanceRollover";
import { PROVIDER_DISPLAY_NAMES } from "@t3tools/contracts/model";
import {
  defaultInstanceIdForDriver,
  ProviderDriverKind,
  type ProviderInstanceConfig,
  ProviderInstanceId,
} from "@t3tools/contracts/providerInstance";
import {
  ClaudeSettings,
  type ServerSettings,
  ServerSettingsError,
} from "@t3tools/contracts/settings";
import { collectUint8StreamText } from "@t3tools/provider-core/server/collectStreamText";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { resolveSpawnCommand } from "@t3tools/shared/shell";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import {
  makeClaudeEnvironment,
  mergeClaudeProcessEnvironment,
  resolveClaudeHomePath,
} from "../../provider/Drivers/ClaudeHome.ts";
import * as ProviderInstanceRegistryMutator from "../../provider/ProviderInstanceRegistryMutator.ts";
import * as ProviderRegistry from "../../provider/ProviderRegistry.ts";
import * as ServerSettingsService from "../../serverSettings.ts";
import { expandHomePath } from "@t3tools/provider-core/server/pathExpansion";
import { accountError, toAccountError } from "./accountErrors.ts";
import * as ClaudeFolder from "./claudeAccountFolder.ts";

const CLAUDE = ProviderDriverKind.make("claudeAgent");
const DEFAULT_CLAUDE = defaultInstanceIdForDriver(CLAUDE);
const NOT_RENEWED = "T3 Code could not start this account again with its shared files.";

export class Accounts extends Context.Service<
  Accounts,
  {
    /** What "Add account" would do. Changes nothing. */
    readonly inspect: (input: AddAccountInput) => Effect.Effect<AccountPlan, AccountError>;
    /** Makes the folder, then its links, then the instance in its group. Repeatable after a failure. */
    readonly add: (input: AddAccountInput) => Effect.Effect<AccountAdded, AccountError>;
    /** Makes the links that this account lacks, and creates its instance again. */
    readonly share: (instanceId: ProviderInstanceId) => Effect.Effect<void, AccountError>;
    /** What each later Claude account of a group shares with the first. */
    readonly sharing: Effect.Effect<ReadonlyArray<AccountSharing>, AccountError>;
    readonly edit: (edit: AccountEdit) => Effect.Effect<void, AccountError>;
  }
>()("t3/fork/accounts/Accounts") {}

const onDisk = <A>(run: () => Promise<A>) => Effect.tryPromise({ try: run, catch: toAccountError });

const decodeClaude = Schema.decodeUnknownOption(ClaudeSettings);
const AuthStatus = Schema.fromJsonString(
  Schema.Struct({
    loggedIn: Schema.Boolean,
    email: Schema.optionalKey(Schema.NullOr(Schema.String)),
  }),
);
const decodeAuthStatus = Schema.decodeUnknownOption(AuthStatus);

/** A built-in account has no entry in the settings until something changes it. */
const builtInInstance = (instanceId: ProviderInstanceId): ProviderInstanceConfig | undefined => {
  const driver = driverOfInstance({}, instanceId);
  return driver === undefined ? undefined : { driver };
};
const instanceOf = (settings: ServerSettings, instanceId: ProviderInstanceId) =>
  settings.providerInstances[instanceId] ?? builtInInstance(instanceId);

const nameOf = (settings: ServerSettings, instanceId: ProviderInstanceId): string => {
  const instance = instanceOf(settings, instanceId);
  return (
    instance?.displayName ??
    (instance === undefined ? undefined : PROVIDER_DISPLAY_NAMES[instance.driver]) ??
    instanceId
  );
};

const groupOf = (settings: ServerSettings, instanceId: ProviderInstanceId) =>
  instanceRolloverGroups(settings).find((group) => group.instanceIds.includes(instanceId));

/** The account whose files the others of its group share. */
const firstOf = (settings: ServerSettings, instanceId: ProviderInstanceId) =>
  groupOf(settings, instanceId)?.instanceIds[0] ?? instanceId;

/** A variable that names a login or a folder belongs to one account. */
const OF_ONE_ACCOUNT = /KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL|AUTH|HEADERS|^CLAUDE_CONFIG_DIR$/i;

/** A new account that starts like `first`, with its own folder and without its credentials. */
const accountLike = (
  first: ProviderInstanceConfig,
  displayName: string,
  homePath: string,
): ProviderInstanceConfig => {
  const environment = (first.environment ?? []).filter(
    (variable) =>
      variable.sensitive !== true &&
      typeof variable.value === "string" &&
      !OF_ONE_ACCOUNT.test(variable.name),
  );
  const config = typeof first.config === "object" && first.config !== null ? first.config : {};
  return {
    driver: first.driver,
    displayName,
    enabled: true,
    ...(environment.length === 0 ? {} : { environment }),
    config: { ...config, enabled: true, homePath },
  };
};

const freeInstanceId = (settings: ServerSettings, name: string) => {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 48);
  const base = `claudeAgent_${slug || "account"}`;
  let id = base;
  for (let n = 2; Object.hasOwn(settings.providerInstances, id); n++) id = `${base}_${n}`;
  return ProviderInstanceId.make(id);
};

/** `added` is off in each project where `first` is off. */
const offWhereFirstIsOff = (
  overrides: ServerSettings["projectSettingsOverrides"],
  first: ProviderInstanceId,
  added: ProviderInstanceId,
) =>
  Object.fromEntries(
    Object.entries(overrides).map(([projectId, entry]) => [
      projectId,
      entry?.providerInstances?.[first]?.enabled === false
        ? {
            ...entry,
            providerInstances: { ...entry.providerInstances, [added]: { enabled: false } },
          }
        : entry,
    ]),
  ) as ServerSettings["projectSettingsOverrides"];

const make = Effect.gen(function* () {
  const settings = yield* ServerSettingsService.ServerSettingsService;
  const registry = yield* ProviderRegistry.ProviderRegistry;
  const mutator = yield* ProviderInstanceRegistryMutator.ProviderInstanceRegistryMutator;
  const random = yield* SecureRandom.SecureRandom;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const path = yield* Path.Path;
  const fileSystem = yield* FileSystem.FileSystem;
  const home = yield* HostProcess.HomeDirectory;
  const platform = yield* HostProcess.Platform;
  const hostEnvironment = yield* HostProcess.Environment;
  // References take their default from the caller. These values are the ones of this server.
  const provideHost = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(
      Effect.provideService(FileSystem.FileSystem, fileSystem),
      Effect.provideService(Path.Path, path),
      Effect.provideService(HostProcess.HomeDirectory, home),
      Effect.provideService(HostProcess.Platform, platform),
      Effect.provideService(HostProcess.Environment, hostEnvironment),
    );
  // Linked since their instance was created. An instance reads its folder only then.
  const outdated = new Set<ProviderInstanceId>();

  const readSettings = settings.getSettings.pipe(Effect.mapError(toAccountError));

  /**
   * Saves what `decide` makes of the settings of that moment, or fails with its reason. Links are
   * made in here too, so they lead to the group that the account is saved in.
   */
  const save = Effect.fnUntraced(function* (
    decide: (current: ServerSettings) => Effect.Effect<ServerSettings, AccountError>,
  ) {
    let refused: AccountError | undefined;
    yield* settings
      .updateWith((current) =>
        decide(current).pipe(
          Effect.mapError((error) => {
            refused = error;
            return new ServerSettingsError({
              settingsPath: "",
              operation: "normalize",
              cause: error,
            });
          }),
        ),
      )
      .pipe(Effect.mapError((error) => refused ?? toAccountError(error)));
  });

  const claudeHome = (instance: ProviderInstanceConfig) => {
    const homePath = Option.match(decodeClaude(instance.config ?? {}), {
      onNone: () => "",
      onSome: (config) => config.homePath,
    });
    const own = instance.environment?.find((variable) => variable.name === "CLAUDE_CONFIG_DIR");
    return resolveClaudeHomePath(
      { homePath },
      typeof own?.value === "string" ? { CLAUDE_CONFIG_DIR: own.value } : hostEnvironment,
    ).pipe(provideHost);
  };

  const claudeAccounts = (current: ServerSettings) =>
    Effect.forEach(
      new Set([DEFAULT_CLAUDE, ...Object.keys(current.providerInstances)] as ProviderInstanceId[]),
      (instanceId) => {
        const instance = instanceOf(current, instanceId);
        return instance?.driver !== CLAUDE
          ? Effect.succeed([])
          : claudeHome(instance).pipe(
              Effect.map((home) => [{ instanceId, name: nameOf(current, instanceId), home }]),
            );
      },
    ).pipe(Effect.map((accounts) => accounts.flat()));

  /** The folder that the others of a group link to, which Claude Code makes at the first start. */
  const firstHomeOf = Effect.fnUntraced(function* (
    current: ServerSettings,
    first: ProviderInstanceConfig,
    firstId: ProviderInstanceId,
  ) {
    const firstHome = yield* claudeHome(first);
    if (yield* onDisk(() => ClaudeFolder.isFolder(firstHome))) return firstHome;
    return yield* accountError("first-unused", nameOf(current, firstId));
  });

  /** The folder that `input` names and the account it shares with, from the given settings. */
  const look = Effect.fnUntraced(function* (current: ServerSettings, input: AddAccountInput) {
    if (platform === "win32") return yield* accountError("windows");
    const firstId = firstOf(current, input.with);
    const first = instanceOf(current, firstId);
    if (first === undefined) return yield* accountError("unknown-account", input.with);
    if (first.driver !== CLAUDE) return yield* accountError("claude-only");
    const folder = yield* onDisk(() =>
      ClaudeFolder.resolveAccountFolder(input.folder ?? proposedAccountFolder(input.name), home),
    );
    return { firstId, first, firstHome: yield* firstHomeOf(current, first, firstId), folder };
  });

  /** Who the folder is signed in as. Only for one that Claude Code used: the question writes files. */
  const signedInAs = Effect.fnUntraced(function* (
    first: ProviderInstanceConfig,
    folder: ClaudeFolder.AccountFolder,
  ) {
    if (!folder.used) return null;
    const config = Option.getOrUndefined(decodeClaude(first.config ?? {}));
    if (config === undefined) return null;
    const own = { ...config, homePath: folder.path };
    const copied = accountLike(first, "", folder.path).environment;
    const env = yield* mergeClaudeProcessEnvironment(own, copied, hostEnvironment).pipe(
      Effect.flatMap((merged) => makeClaudeEnvironment(own, merged)),
    );
    const command = yield* resolveSpawnCommand(
      expandHomePath(config.binaryPath, home),
      ["auth", "status", "--json"],
      { env },
    );
    const child = yield* spawner.spawn(
      ChildProcess.make(command.command, command.args, {
        env,
        extendEnv: false,
        shell: command.shell,
        cwd: home,
        forceKillAfter: "3 seconds",
      }),
    );
    const [stdout] = yield* Effect.all(
      [
        collectUint8StreamText({ stream: child.stdout, maxBytes: 64 * 1024 }),
        Stream.runDrain(child.stderr),
      ],
      { concurrency: "unbounded" },
    );
    const status = Option.getOrUndefined(decodeAuthStatus(stdout.text));
    if (status?.loggedIn !== true) return null;
    const email = status.email?.trim();
    return email ? { email } : {};
  }, provideHost);

  const inspect: Accounts["Service"]["inspect"] = Effect.fn("Accounts.inspect")(function* (input) {
    const current = yield* readSettings;
    const { firstId, first, firstHome, folder } = yield* look(current, input);
    const accounts = yield* claudeAccounts(current);
    const present = yield* onDisk(() => ClaudeFolder.accountOfFolder(folder, accounts));
    if (present !== undefined) return yield* accountError("folder-in-use", present.name);
    const signedIn = yield* signedInAs(first, folder).pipe(
      Effect.scoped,
      Effect.timeoutOption("20 seconds"),
      Effect.map(Option.getOrElse(() => null)),
      // An answer that does not come leaves the sign-in open. The account page shows it later.
      Effect.orElseSucceed(() => null),
    );
    const sameAs =
      signedIn?.email === undefined
        ? undefined
        : (yield* registry.getProviders).find(
            (provider) =>
              provider.driver === CLAUDE &&
              provider.auth.email?.toLowerCase() === signedIn.email?.toLowerCase(),
          );
    return {
      folder: folder.shown,
      exists: folder.exists,
      firstName: nameOf(current, firstId),
      signedIn,
      ...(sameAs === undefined ? {} : { sameAs: nameOf(current, sameAs.instanceId) }),
      parts: yield* onDisk(() => ClaudeFolder.accountParts(firstHome, folder.path)),
    };
  });

  /** Makes the links that `instanceId` lacks, in the settings lock. `renew` belongs after it. */
  const link = Effect.fnUntraced(function* (
    current: ServerSettings,
    instanceId: ProviderInstanceId,
  ) {
    if (platform === "win32") return yield* accountError("windows");
    const firstId = firstOf(current, instanceId);
    const [first, instance] = [instanceOf(current, firstId), instanceOf(current, instanceId)];
    if (first === undefined || instance === undefined)
      return yield* accountError("unknown-account", instanceId);
    if (instance.driver !== CLAUDE) return yield* accountError("claude-only");
    if (firstId === instanceId) return;
    const [from, to] = [yield* firstHomeOf(current, first, firstId), yield* claudeHome(instance)];
    yield* onDisk(() =>
      ClaudeFolder.shareAccountParts(from, to, () => void outdated.add(instanceId)),
    );
  });

  /** Creates the instance again when it got a link, until that worked once. */
  const renew = (instanceId: ProviderInstanceId) =>
    Effect.suspend(() =>
      outdated.has(instanceId) ? mutator.rebuild([instanceId]) : Effect.void,
    ).pipe(
      Effect.tap(() => Effect.sync(() => outdated.delete(instanceId))),
      Effect.catchCause((cause) =>
        Effect.logError("An account could not be created again", cause).pipe(
          Effect.andThen(Effect.fail(accountError("failed", NOT_RENEWED))),
        ),
      ),
    );

  /** Runs `step`, then `renew`, also after a failure of `step`, which stays the answer. */
  const thenRenew = Effect.fnUntraced(function* (
    step: Effect.Effect<unknown, AccountError>,
    instanceIdOf: () => ProviderInstanceId,
  ) {
    const result = yield* Effect.result(step);
    const renewed = yield* Effect.result(renew(instanceIdOf()));
    yield* Effect.fromResult(result);
    yield* Effect.fromResult(renewed);
  }, Effect.uninterruptible);

  const add: Accounts["Service"]["add"] = Effect.fn("Accounts.add")(function* (input) {
    const newGroupId = yield* random.uuidV4();
    let added = { instanceId: DEFAULT_CLAUDE, folder: "" };
    const addNow = Effect.fnUntraced(function* (latest: ServerSettings) {
      const { firstId, first, firstHome, folder } = yield* look(latest, input);
      const accounts = yield* claudeAccounts(latest);
      const present = yield* onDisk(() => ClaudeFolder.accountOfFolder(folder, accounts));
      if (present !== undefined) {
        // A repeated call finds the account that the first one saved, and completes it.
        const { instanceId, name } = present;
        const group = groupOf(latest, instanceId);
        if (group === undefined || group.id !== groupOf(latest, input.with)?.id)
          return yield* accountError("folder-in-use", name);
        added = { instanceId, folder: folder.shown };
        yield* link(latest, instanceId);
        return latest;
      }
      const instanceId = freeInstanceId(latest, input.name);
      const withInstance: ServerSettings = {
        ...latest,
        providerInstances: {
          ...latest.providerInstances,
          [instanceId]: accountLike(first, input.name, folder.shown),
        },
        projectSettingsOverrides: offWhereFirstIsOff(
          latest.projectSettingsOverrides,
          firstId,
          instanceId,
        ),
      };
      const started =
        groupOf(latest, input.with) === undefined
          ? editAccountGroups(withInstance, { type: "start", instanceId: input.with }, newGroupId)
          : latest.instanceRollover.groups;
      const grouped: ServerSettings = {
        ...withInstance,
        instanceRollover: { ...latest.instanceRollover, groups: started ?? [] },
      };
      const group = groupOf(grouped, input.with);
      const groups =
        group && editAccountGroups(grouped, { type: "place", instanceId, group: group.id }, "");
      if (groups === undefined) return yield* accountError("unknown-account", input.with);
      // The links come before the instance: Claude Code makes real folders in their place when it
      // starts or signs in, and T3 Code starts it as soon as the instance is saved.
      yield* onDisk(() => ClaudeFolder.shareAccountParts(firstHome, folder.path));
      added = { instanceId, folder: folder.shown };
      return { ...grouped, instanceRollover: { ...grouped.instanceRollover, groups } };
    });
    yield* thenRenew(save(addNow), () => added.instanceId);
    return added;
  });

  const share: Accounts["Service"]["share"] = Effect.fn("Accounts.share")((instanceId) =>
    thenRenew(
      settings
        .withSettingsSnapshot((current) => link(current, instanceId))
        .pipe(Effect.mapError(toAccountError)),
      () => instanceId,
    ),
  );

  const sharing = Effect.gen(function* () {
    if (platform === "win32") return [];
    const current = yield* readSettings;
    return yield* Effect.forEach(
      instanceRolloverGroups(current).flatMap(({ driver, instanceIds: [first, ...others] }) =>
        driver === CLAUDE && first !== undefined
          ? others.map((instanceId) => ({ first, instanceId }))
          : [],
      ),
      Effect.fnUntraced(function* ({ first, instanceId }) {
        const [from, to] = yield* Effect.all([
          claudeHome(instanceOf(current, first)!),
          claudeHome(instanceOf(current, instanceId)!),
        ]);
        const parts = yield* Effect.result(onDisk(() => ClaudeFolder.accountParts(from, to)));
        const failed = Result.isFailure(parts)
          ? parts.failure.message
          : outdated.has(instanceId)
            ? NOT_RENEWED
            : undefined;
        return {
          instanceId,
          firstName: nameOf(current, first),
          parts: Result.isSuccess(parts) ? parts.success : [],
          ...(failed === undefined ? {} : { failed }),
        };
      }),
    );
  }).pipe(Effect.withSpan("Accounts.sharing"));

  const edit: Accounts["Service"]["edit"] = Effect.fn("Accounts.edit")(function* (change) {
    const newGroupId = yield* random.uuidV4();
    yield* save((current) => {
      if (change.type === "rename") {
        const instance =
          current.providerInstances[change.instanceId] ?? builtInInstance(change.instanceId);
        return instance === undefined
          ? Effect.fail(accountError("unknown-account", change.instanceId))
          : Effect.succeed({
              ...current,
              providerInstances: {
                ...current.providerInstances,
                [change.instanceId]: { ...instance, displayName: change.name },
              },
            });
      }
      const groups = editAccountGroups(current, change, newGroupId);
      return groups === undefined
        ? Effect.fail(
            accountError(
              "unknown-account",
              "instanceId" in change ? change.instanceId : change.group,
            ),
          )
        : Effect.succeed({
            ...current,
            instanceRollover: { ...current.instanceRollover, groups },
          });
    });
  });

  return Accounts.of({ inspect, add, share, sharing, edit });
});

export const layer = Layer.effect(Accounts, make);
