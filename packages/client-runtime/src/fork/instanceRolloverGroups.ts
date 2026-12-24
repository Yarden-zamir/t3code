import {
  InstanceRolloverGroupId,
  instanceRolloverGroups,
  type StoredRolloverGroup,
} from "@t3tools/contracts/forkInstanceRollover";
import { PROVIDER_DISPLAY_NAMES } from "@t3tools/contracts/model";
import type { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import type { ServerSettings } from "@t3tools/contracts/settings";
import { msg } from "gt-i18n";

/** Fork: the copy of the setting, the same on every client. */
export const INSTANCE_ROLLOVER_COPY = {
  title: msg("Continue on another instance"),
  description: msg(
    "At a usage limit, a thread continues on the first other instance of its group that has room, and stays there until that one is full too. While all are full, it waits as it does without this setting.",
  ),
  groups: msg("Instance groups"),
  groupsDescription: msg(
    "The instances of a group replace each other, in this order. Each instance can be in one group.",
  ),
  noGroups: msg("Sign in to a second instance of the same provider to make a group."),
  groupName: msg("Group name"),
  addGroup: msg("Add group"),
  addInstance: msg("Add instance"),
} as const;

/** The switch for several machines: null while they differ. Their groups always do. */
export const rolloverSwitchValue = (
  machines: ReadonlyArray<{ readonly settings: Pick<ServerSettings, "instanceRollover"> }>,
): boolean | null => {
  const values = new Set(machines.map(({ settings }) => settings.instanceRollover.enabled));
  return values.size === 1 ? values.has(true) : null;
};

interface RolloverMember {
  readonly instanceId: ProviderInstanceId;
  readonly name: string;
}

interface RolloverCandidates {
  readonly driver: ProviderDriverKind;
  readonly provider: string;
  readonly members: ReadonlyArray<RolloverMember>;
}

export interface RolloverGroupView extends RolloverCandidates {
  readonly id: InstanceRolloverGroupId;
  readonly name: string;
  /** Instances of the same provider that are in no group. */
  readonly addable: ReadonlyArray<RolloverMember>;
}

export interface RolloverEditor {
  readonly groups: ReadonlyArray<RolloverGroupView>;
  /** Providers with several instances, of which at least one is in no group: each can start one. */
  readonly startable: ReadonlyArray<RolloverCandidates>;
}

export type RolloverEdit =
  | { readonly type: "move"; readonly instanceId: ProviderInstanceId; readonly steps: number }
  | { readonly type: "remove"; readonly instanceId: ProviderInstanceId }
  | {
      readonly type: "add";
      readonly group: InstanceRolloverGroupId;
      readonly instanceId: ProviderInstanceId;
    }
  | { readonly type: "rename"; readonly group: InstanceRolloverGroupId; readonly name: string }
  /** `id` is a new unique id. */
  | { readonly type: "start"; readonly driver: ProviderDriverKind; readonly id: string };

const MEMBER_ACTIONS = [
  { id: "up", title: msg("Move up"), steps: -1 },
  { id: "down", title: msg("Move down"), steps: 1 },
  { id: "remove", title: msg("Remove from group"), steps: 0 },
] as const;

/** The menu of one instance in a group, for the mobile apps. */
export const rolloverMemberActions = (group: RolloverGroupView, position: number) =>
  MEMBER_ACTIONS.filter(({ steps }) => {
    const to = position + steps;
    return to >= 0 && to < group.members.length;
  });

/** The edit that the action `id` of `rolloverMemberActions` makes. */
export const rolloverMemberEdit = (instanceId: ProviderInstanceId, id: string): RolloverEdit =>
  id === "remove"
    ? { type: "remove", instanceId }
    : { type: "move", instanceId, steps: id === "up" ? -1 : 1 };

const providerName = (driver: ProviderDriverKind) => PROVIDER_DISPLAY_NAMES[driver] ?? driver;

/** What the settings of one environment show, from its settings and its provider instances. */
export function rolloverEditor(
  settings: Pick<ServerSettings, "instanceRollover" | "providerInstances">,
  providers: ReadonlyArray<ServerProvider>,
): RolloverEditor {
  const nameOf = (instanceId: ProviderInstanceId, driver: ProviderDriverKind) =>
    providers.find((provider) => provider.instanceId === instanceId)?.displayName ??
    settings.providerInstances[instanceId]?.displayName ??
    providerName(driver);
  const stored = instanceRolloverGroups(settings);
  const grouped = new Set(stored.flatMap((group) => group.instanceIds));
  const free = new Map<ProviderDriverKind, Array<RolloverMember>>();
  const count = new Map<ProviderDriverKind, number>();
  for (const { instanceId, driver, enabled } of providers) {
    if (!enabled) continue;
    count.set(driver, (count.get(driver) ?? 0) + 1);
    if (grouped.has(instanceId)) continue;
    const members = free.get(driver) ?? [];
    members.push({ instanceId, name: nameOf(instanceId, driver) });
    free.set(driver, members);
  }
  return {
    groups: stored.map(({ id, name, driver, instanceIds }) => ({
      id,
      name,
      driver,
      provider: providerName(driver),
      members: instanceIds.map((instanceId) => ({ instanceId, name: nameOf(instanceId, driver) })),
      addable: free.get(driver) ?? [],
    })),
    startable: [...free].flatMap(([driver, members]) =>
      (count.get(driver) ?? 0) < 2 ? [] : [{ driver, provider: providerName(driver), members }],
    ),
  };
}

/** The groups to save after `edit`, for `instanceRollover.groups`. */
export function editRolloverGroups(
  editor: RolloverEditor,
  edit: RolloverEdit,
): ReadonlyArray<StoredRolloverGroup> {
  const groups = editor.groups.map(({ id, name, members }) => ({
    id,
    name,
    instanceIds: members.map((member) => member.instanceId),
  }));
  switch (edit.type) {
    case "move":
      return groups.map((group) => {
        const from = group.instanceIds.indexOf(edit.instanceId);
        const to = from + edit.steps;
        if (from === -1 || to < 0 || to >= group.instanceIds.length) return group;
        const instanceIds = group.instanceIds.filter(
          (instanceId) => instanceId !== edit.instanceId,
        );
        instanceIds.splice(to, 0, edit.instanceId);
        return { ...group, instanceIds };
      });
    case "remove":
      return groups
        .map((group) => ({
          ...group,
          instanceIds: group.instanceIds.filter((instanceId) => instanceId !== edit.instanceId),
        }))
        .filter((group) => group.instanceIds.length > 0);
    case "add":
      return groups.map((group) =>
        group.id === edit.group
          ? { ...group, instanceIds: [...group.instanceIds, edit.instanceId] }
          : group,
      );
    case "rename": {
      const name = edit.name.trim();
      return groups.map((group) => (group.id === edit.group && name ? { ...group, name } : group));
    }
    case "start": {
      const started = editor.startable.find((group) => group.driver === edit.driver);
      if (started === undefined) return groups;
      const names = new Set(groups.map((group) => group.name));
      let name = started.provider;
      for (let n = 2; names.has(name); n++) name = `${started.provider} ${n}`;
      const instanceIds = started.members.map((member) => member.instanceId);
      return [...groups, { id: InstanceRolloverGroupId.make(edit.id), name, instanceIds }];
    }
  }
}
