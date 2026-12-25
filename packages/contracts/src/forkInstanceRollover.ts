/**
 * Fork: provider instances that replace each other at a usage limit (docs/fork/features.md,
 * "Accounts"). The groups are stored as a plain list, and
 * `instanceRolloverGroups` is the one place that repairs them, so every reader calls it.
 */
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { NonNegativeInt, TrimmedNonEmptyString } from "./baseSchemas.ts";
import { PROVIDER_DISPLAY_NAMES } from "./model.ts";
import {
  ProviderDriverKind,
  ProviderInstanceId,
  type ProviderInstanceConfigMap,
} from "./providerInstance.ts";

export const InstanceRolloverGroupId = TrimmedNonEmptyString.pipe(
  Schema.brand("InstanceRolloverGroupId"),
);
export type InstanceRolloverGroupId = typeof InstanceRolloverGroupId.Type;

const StoredRolloverGroup = Schema.Struct({
  /** Stays the same while the name and the instances change. */
  id: InstanceRolloverGroupId,
  name: TrimmedNonEmptyString,
  /** In the order of preference. */
  instanceIds: Schema.Array(ProviderInstanceId),
});
export type StoredRolloverGroup = typeof StoredRolloverGroup.Type;
const RolloverGroups = Schema.Array(StoredRolloverGroup);

export const InstanceRolloverSettings = Schema.Struct({
  enabled: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  groups: RolloverGroups.pipe(Schema.withDecodingDefault(Effect.succeed([]))),
});
export type InstanceRolloverSettings = typeof InstanceRolloverSettings.Type;

/** A patched field replaces the saved one: `groups` is always the whole list. */
export const InstanceRolloverSettingsPatch = Schema.Struct({
  enabled: Schema.optionalKey(Schema.Boolean),
  groups: Schema.optionalKey(RolloverGroups),
});

export interface InstanceRolloverGroup extends StoredRolloverGroup {
  readonly driver: ProviderDriverKind;
}

interface RolloverSettingsSource {
  readonly instanceRollover: InstanceRolloverSettings;
  readonly providerInstances: ProviderInstanceConfigMap;
}

/** A built-in instance has the id of its driver, also without an entry in the settings. */
export const driverOfInstance = (
  instances: ProviderInstanceConfigMap,
  instanceId: ProviderInstanceId,
): ProviderDriverKind | undefined => {
  if (Object.hasOwn(instances, instanceId)) return instances[instanceId]?.driver;
  const driver = ProviderDriverKind.make(instanceId);
  return Object.hasOwn(PROVIDER_DISPLAY_NAMES, driver) ? driver : undefined;
};

/**
 * The stored groups, repaired: an instance that no longer exists is out, an instance is only in
 * the first group that names it, a group keeps only the driver of its first instance, and only the
 * first group with an id counts.
 */
export function instanceRolloverGroups(
  settings: RolloverSettingsSource,
): ReadonlyArray<InstanceRolloverGroup> {
  const taken = new Set<ProviderInstanceId>();
  const groupIds = new Set<InstanceRolloverGroupId>();
  return settings.instanceRollover.groups.flatMap((stored) => {
    if (groupIds.has(stored.id)) return [];
    let driver: ProviderDriverKind | undefined;
    const instanceIds: Array<ProviderInstanceId> = [];
    for (const instanceId of stored.instanceIds) {
      const own = driverOfInstance(settings.providerInstances, instanceId);
      if (own === undefined || taken.has(instanceId) || (driver ?? own) !== own) continue;
      driver = own;
      taken.add(instanceId);
      instanceIds.push(instanceId);
    }
    if (driver === undefined) return [];
    groupIds.add(stored.id);
    return [{ ...stored, driver, instanceIds }];
  });
}

/** The group that replaces `instanceId` at a usage limit, or undefined while none can. */
export function rolloverGroupOf(
  settings: RolloverSettingsSource,
  instanceId: ProviderInstanceId,
): InstanceRolloverGroup | undefined {
  if (!settings.instanceRollover.enabled) return undefined;
  const group = instanceRolloverGroups(settings).find((candidate) =>
    candidate.instanceIds.includes(instanceId),
  );
  return group === undefined || group.instanceIds.length < 2 ? undefined : group;
}

/** The settings without a removed instance, so a new instance with its id starts in no group. */
export const withoutRolloverInstance = (
  { enabled, groups }: InstanceRolloverSettings,
  removed: ProviderInstanceId,
): InstanceRolloverSettings => ({
  enabled,
  groups: groups
    .map((group) => ({
      ...group,
      instanceIds: group.instanceIds.filter((instanceId) => instanceId !== removed),
    }))
    .filter((group) => group.instanceIds.length > 0),
});

/** One change of the groups. Each one says where things end up, so a repeated call is harmless. */
export const AccountEdit = Schema.Union([
  /** Puts an instance into a group, also from another one, at `position` or at the end. */
  Schema.Struct({
    type: Schema.Literal("place"),
    instanceId: ProviderInstanceId,
    group: InstanceRolloverGroupId,
    position: Schema.optionalKey(NonNegativeInt),
  }),
  Schema.Struct({ type: Schema.Literal("leave"), instanceId: ProviderInstanceId }),
  /** A new group with this instance, also from another group. */
  Schema.Struct({ type: Schema.Literal("start"), instanceId: ProviderInstanceId }),
  Schema.Struct({
    type: Schema.Literal("rename-group"),
    group: InstanceRolloverGroupId,
    name: TrimmedNonEmptyString,
  }),
  Schema.Struct({
    type: Schema.Literal("rename"),
    instanceId: ProviderInstanceId,
    name: TrimmedNonEmptyString,
  }),
]);
export type AccountEdit = typeof AccountEdit.Type;
export type AccountGroupEdit = Exclude<AccountEdit, { readonly type: "rename" }>;

/** The first free name after `name`, `name 2` and so on. */
const freeName = (name: string, groups: ReadonlyArray<StoredRolloverGroup>): string => {
  const names = new Set(groups.map((group) => group.name));
  let free = name;
  for (let n = 2; names.has(free); n++) free = `${name} ${n}`;
  return free;
};

/** The groups after `edit`, or undefined when it names a group or an instance that does not fit. */
export function editAccountGroups(
  settings: RolloverSettingsSource,
  edit: AccountGroupEdit,
  newGroupId: string,
): ReadonlyArray<StoredRolloverGroup> | undefined {
  const groups = instanceRolloverGroups(settings);
  const target = "group" in edit ? groups.find(({ id }) => id === edit.group) : undefined;
  if (edit.type === "rename-group") {
    if (target === undefined) return undefined;
    return groups.map(({ id, name, instanceIds }) => ({
      id,
      name: id === edit.group ? edit.name : name,
      instanceIds,
    }));
  }
  const { instanceId } = edit;
  const driver = driverOfInstance(settings.providerInstances, instanceId);
  if (driver === undefined || (edit.type === "place" && target?.driver !== driver))
    return undefined;
  const next = groups
    .map(({ id, name, instanceIds }) => {
      const rest = instanceIds.filter((candidate) => candidate !== instanceId);
      if (edit.type === "place" && id === edit.group)
        rest.splice(edit.position ?? rest.length, 0, instanceId);
      return { id, name, instanceIds: rest };
    })
    .filter((group) => group.instanceIds.length > 0);
  if (edit.type !== "start") return next;
  const name = freeName(PROVIDER_DISPLAY_NAMES[driver] ?? driver, next);
  return [
    ...next,
    { id: InstanceRolloverGroupId.make(newGroupId), name, instanceIds: [instanceId] },
  ];
}

/** What the Claude accounts of a group share: the links that "Add account" makes, in this order. */
export const ACCOUNT_PARTS = [
  "projects",
  "settings.json",
  "CLAUDE.md",
  "keybindings.json",
  "skills",
  "plugins",
  "hooks",
  "agents",
  "commands",
] as const;
const AccountPart = Schema.Literals(ACCOUNT_PARTS);
export type AccountPart = typeof AccountPart.Type;

const AccountPartStatus = Schema.Struct({
  part: AccountPart,
  /**
   * What the account has there. `free`: nothing, or an empty folder. `own`: its own file or folder,
   * which stays beside the link as `keptAs`. `own-conversations`: never touched. `elsewhere`: a
   * link to another place, which stays.
   */
  state: Schema.Literals(["shared", "free", "own", "own-conversations", "elsewhere"]),
  keptAs: Schema.optionalKey(TrimmedNonEmptyString),
});
export type AccountPartStatus = typeof AccountPartStatus.Type;

/** `with` is an account of the group, or one without a group, which then starts one. */
export const AddAccountInput = Schema.Struct({
  with: ProviderInstanceId,
  name: TrimmedNonEmptyString.check(Schema.isMaxLength(64)),
  /** Below the home folder of the server's user. Without it, `~/.claude_<name>`. */
  folder: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(1024))),
});
export type AddAccountInput = typeof AddAccountInput.Type;

/** `~/.claude_<name>` in letters that every shell takes as they are. */
export const proposedAccountFolder = (name: string): string => {
  const slug = name
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  return `~/.claude_${slug || "account"}`;
};

/** What "Add account" found and will do. Nothing is changed yet. */
export const AccountPlan = Schema.Struct({
  folder: TrimmedNonEmptyString,
  exists: Schema.Boolean,
  /** The account whose parts the new one shares. */
  firstName: TrimmedNonEmptyString,
  /** The sign-in that the folder holds already. */
  signedIn: Schema.NullOr(Schema.Struct({ email: Schema.optionalKey(TrimmedNonEmptyString) })),
  /** Another account here with the same address, which then has the same limits. */
  sameAs: Schema.optionalKey(TrimmedNonEmptyString),
  parts: Schema.Array(AccountPartStatus),
});
export type AccountPlan = typeof AccountPlan.Type;

export const AccountAdded = Schema.Struct({
  instanceId: ProviderInstanceId,
  folder: TrimmedNonEmptyString,
});
export type AccountAdded = typeof AccountAdded.Type;

export const AccountInput = Schema.Struct({ instanceId: ProviderInstanceId });

/** What a later account of a group shares with the first one. */
export const AccountSharing = Schema.Struct({
  instanceId: ProviderInstanceId,
  firstName: TrimmedNonEmptyString,
  parts: Schema.Array(AccountPartStatus),
  /** Why this account could not be read or started again. The other accounts have their answer. */
  failed: Schema.optionalKey(Schema.String),
});
export type AccountSharing = typeof AccountSharing.Type;

export class AccountError extends Schema.TaggedError<AccountError>()("AccountError", {
  reason: Schema.Literals([
    "outside-home",
    "folder-in-use",
    "folder-inside-account",
    "not-a-folder",
    "other-files",
    "parent-missing",
    "unknown-account",
    "claude-only",
    "first-unused",
    "windows",
    "failed",
  ]),
  /** The folder, the file or the account that the reason is about. */
  detail: Schema.optionalKey(Schema.String),
  /** English, for agents. Clients write their own text from the reason. */
  message: Schema.String,
}) {}
