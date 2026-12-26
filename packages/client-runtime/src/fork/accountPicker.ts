/** Fork: a group of accounts as one entry of the model picker, the same on every client. */
import {
  type InstanceRolloverGroup,
  instanceRolloverGroups,
} from "@t3tools/contracts/forkInstanceRollover";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import {
  accountsOn,
  type GroupPlace,
  groupStart,
  startSelection,
} from "@t3tools/shared/forkAccounts";
import * as UsageLimits from "@t3tools/shared/usageLimits";

/** One item for each group: that of the selected account while it is on, else where a pick starts. */
export function onePerGroup<Item>(
  place: GroupPlace,
  items: ReadonlyArray<Item>,
  selected: ReadonlyArray<ProviderInstanceId | undefined>,
  idOf: (item: Item) => string,
  named: (item: Item, group: InstanceRolloverGroup) => Item,
): ReadonlyArray<Item> {
  if (!place.settings?.instanceRollover?.groups.length) return items;
  const ids = new Set(items.map(idOf));
  const shown = new Map<string, InstanceRolloverGroup | null>();
  for (const group of instanceRolloverGroups(place.settings)) {
    const { instanceIds } = group;
    const on = accountsOn(place, instanceIds)
      .map(({ instanceId }) => instanceId)
      .filter((id) => ids.has(id));
    const chosen = on.filter((id) => selected.includes(id));
    const start = groupStart(place, on[0] ?? instanceIds[0]!);
    const entries = chosen.length > 0 ? chosen : [on.includes(start) ? start : on[0]];
    for (const id of instanceIds) shown.set(id, entries.includes(id) ? group : null);
  }
  return items.flatMap((item) => {
    const group = shown.get(idOf(item));
    return group === undefined ? [item] : group === null ? [] : [named(item, group)];
  });
}

export interface PhoneList<Model> {
  readonly providerKey: string;
  readonly providerLabel: string;
  readonly models: ReadonlyArray<Model>;
}

/** The provider lists of a phone, with one list for each group. */
export const onePhoneListPerGroup = <List extends PhoneList<object>>(
  place: GroupPlace,
  lists: ReadonlyArray<List>,
  selected: ProviderInstanceId | undefined,
): ReadonlyArray<List> =>
  onePerGroup(
    place,
    lists,
    [selected],
    ({ providerKey }) => providerKey,
    (list, { name: providerLabel }) => ({
      ...list,
      providerLabel,
      models: list.models.map((model) => ({ ...model, providerLabel })),
    }),
  );

/** `resolveNewThreadModelSelection` for a client, where a group starts on its first ready account. */
export function resolveNewThreadModelSelection(
  input: Parameters<typeof UsageLimits.resolveNewThreadModelSelection>[0],
) {
  const { settings, providers, projectId } = input;
  const start = (selection: ModelSelection | null) =>
    startSelection({ settings, providers }, projectId, selection);
  return UsageLimits.resolveNewThreadModelSelection({
    ...input,
    defaultSelection: start(input.defaultSelection),
    fallbackSelection: start(input.fallbackSelection),
  });
}
