/**
 * Fork: provider instances that replace each other at a usage limit (docs/fork/features.md,
 * "Continue on another instance"). The groups are stored as a plain list, and
 * `instanceRolloverGroups` is the one place that repairs them, so every reader calls it.
 */
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { TrimmedNonEmptyString } from "./baseSchemas.ts";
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
const driverOfInstance = (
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

/**
 * How long an instance counts as full when it named no reset time. Five hours is the shortest
 * plan window of the providers, so an earlier try would meet the same limit.
 */
export const UNKNOWN_RESET_HOLD_MS = 5 * 60 * 60 * 1000;

/** When a run that ended at `endedAt` without a reset time is tried again. */
export const unknownResetRetryAt = (endedAt: DateTime.Utc) =>
  DateTime.formatIso(DateTime.add(endedAt, { milliseconds: UNKNOWN_RESET_HOLD_MS }));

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
