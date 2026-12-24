import { instanceRolloverGroups } from "@t3tools/contracts/forkInstanceRollover";
import { PROVIDER_DISPLAY_NAMES } from "@t3tools/contracts/model";
import type { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import type { ServerSettings } from "@t3tools/contracts/settings";
import { msg } from "gt-i18n";

/** Fork: the copy of the setting, the same on every client. */
export const INSTANCE_ROLLOVER_COPY = {
  title: msg("Continue on another instance"),
  description: msg(
    "At a usage limit, a thread continues on the first instance of its group that has room, and stays there until that one is full too.",
  ),
  groups: msg("Instance groups"),
  groupsDescription: msg(
    "The instances of a group replace each other, in this order. Each instance can be in one group.",
  ),
  noGroups: msg("Sign in to a second instance of the same provider to make a group."),
  addGroup: msg("Add group"),
  addInstance: msg("Add instance"),
} as const;

interface RolloverMember {
  readonly instanceId: ProviderInstanceId;
  readonly name: string;
}

export interface RolloverGroupView {
  readonly driver: ProviderDriverKind;
  readonly provider: string;
  readonly members: ReadonlyArray<RolloverMember>;
  /** Instances of the same provider that are in no group. */
  readonly addable: ReadonlyArray<RolloverMember>;
}

export interface RolloverEditor {
  readonly groups: ReadonlyArray<RolloverGroupView>;
  /** Providers with at least two instances in no group: each can start one. */
  readonly startable: ReadonlyArray<Omit<RolloverGroupView, "addable">>;
}

export type RolloverEdit =
  | { readonly type: "move"; readonly instanceId: ProviderInstanceId; readonly steps: number }
  | { readonly type: "remove"; readonly instanceId: ProviderInstanceId }
  | { readonly type: "add"; readonly group: number; readonly instanceId: ProviderInstanceId }
  | { readonly type: "start"; readonly driver: ProviderDriverKind };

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
  for (const { instanceId, driver, enabled } of providers) {
    if (!enabled || grouped.has(instanceId)) continue;
    const members = free.get(driver) ?? [];
    members.push({ instanceId, name: nameOf(instanceId, driver) });
    free.set(driver, members);
  }
  return {
    groups: stored.map(({ driver, instanceIds }) => ({
      driver,
      provider: providerName(driver),
      members: instanceIds.map((instanceId) => ({ instanceId, name: nameOf(instanceId, driver) })),
      addable: free.get(driver) ?? [],
    })),
    startable: [...free].flatMap(([driver, members]) =>
      members.length < 2 ? [] : [{ driver, provider: providerName(driver), members }],
    ),
  };
}

/** The groups to save after `edit`, for `instanceRollover.groups`. */
export function editRolloverGroups(
  editor: RolloverEditor,
  edit: RolloverEdit,
): ReadonlyArray<ReadonlyArray<ProviderInstanceId>> {
  const groups = editor.groups.map((group) => group.members.map((member) => member.instanceId));
  switch (edit.type) {
    case "move":
      return groups.map((group) => {
        const from = group.indexOf(edit.instanceId);
        const to = from + edit.steps;
        if (from === -1 || to < 0 || to >= group.length) return group;
        const moved = group.filter((instanceId) => instanceId !== edit.instanceId);
        moved.splice(to, 0, edit.instanceId);
        return moved;
      });
    case "remove":
      return groups
        .map((group) => group.filter((instanceId) => instanceId !== edit.instanceId))
        .filter((group) => group.length > 0);
    case "add":
      return groups.map((group, index) =>
        index === edit.group ? [...group, edit.instanceId] : group,
      );
    case "start": {
      const started = editor.startable.find((group) => group.driver === edit.driver);
      return started === undefined
        ? groups
        : [...groups, started.members.map((member) => member.instanceId)];
    }
  }
}
