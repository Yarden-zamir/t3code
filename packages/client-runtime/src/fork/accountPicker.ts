/** Fork: a group of accounts as one entry of the model picker, the same on every client. */
import type { InstanceRolloverGroup } from "@t3tools/contracts/forkInstanceRollover";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import {
  accountGroupOf,
  type GroupPlace,
  groupStart,
  startSelection,
} from "@t3tools/shared/forkAccounts";
import * as UsageLimits from "@t3tools/shared/usageLimits";

/** One item for each group: that of the selected account, else that where a pick starts. */
export const onePerGroup = <Item>(
  place: GroupPlace,
  items: ReadonlyArray<Item>,
  selected: ReadonlyArray<ProviderInstanceId | undefined>,
  idOf: (item: Item) => string,
  named: (item: Item, group: InstanceRolloverGroup) => Item,
): ReadonlyArray<Item> =>
  items.flatMap((item) => {
    const id = idOf(item) as ProviderInstanceId;
    const group = accountGroupOf(place.settings, id);
    if (group === undefined) return [item];
    const isEntry = group.instanceIds.some((account) => selected.includes(account))
      ? selected.includes(id)
      : id === groupStart(place, group.instanceIds[0]!);
    return isEntry ? [named(item, group)] : [];
  });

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
