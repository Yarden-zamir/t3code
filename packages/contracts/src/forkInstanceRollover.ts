/**
 * Fork: provider instances that replace each other at a usage limit (docs/fork/features.md,
 * "Continue on another instance"). The groups are stored as plain lists, and
 * `instanceRolloverGroups` is the one place that repairs them, so every reader calls it.
 */
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { PROVIDER_DISPLAY_NAMES } from "./model.ts";
import {
  ProviderDriverKind,
  ProviderInstanceId,
  type ProviderInstanceConfigMap,
} from "./providerInstance.ts";

const RolloverGroups = Schema.Array(Schema.Array(ProviderInstanceId));

/** `groups` holds the instances of each group in the order of preference. */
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

export interface InstanceRolloverGroup {
  readonly driver: ProviderDriverKind;
  readonly instanceIds: ReadonlyArray<ProviderInstanceId>;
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
 * the first group that names it, and a group keeps only the driver of its first instance.
 */
export function instanceRolloverGroups(
  settings: RolloverSettingsSource,
): ReadonlyArray<InstanceRolloverGroup> {
  const taken = new Set<ProviderInstanceId>();
  return settings.instanceRollover.groups.flatMap((stored) => {
    let driver: ProviderDriverKind | undefined;
    const instanceIds: Array<ProviderInstanceId> = [];
    for (const instanceId of stored) {
      const own = driverOfInstance(settings.providerInstances, instanceId);
      if (own === undefined || taken.has(instanceId) || (driver ?? own) !== own) continue;
      driver = own;
      taken.add(instanceId);
      instanceIds.push(instanceId);
    }
    return driver === undefined ? [] : [{ driver, instanceIds }];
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
    .map((group) => group.filter((instanceId) => instanceId !== removed))
    .filter((group) => group.length > 0),
});
