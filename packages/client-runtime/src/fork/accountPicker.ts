/** Fork: a group of accounts as one entry of the model picker. The phone apps list each account. */
import { instanceRolloverGroups } from "@t3tools/contracts/forkInstanceRollover";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import {
  accountsOn,
  type GroupPlace,
  groupStart,
  startSelection,
} from "@t3tools/shared/forkAccounts";
import * as UsageLimits from "@t3tools/shared/usageLimits";

/** One entry for each group, with its name: that of the selected account while it is on, else where a pick starts. */
export function onePerGroup<
  Entry extends { readonly instanceId: ProviderInstanceId; readonly displayName: string },
>(
  place: GroupPlace,
  entries: ReadonlyArray<Entry>,
  selected: ReadonlyArray<ProviderInstanceId>,
): ReadonlyArray<Entry> {
  if (!place.settings?.instanceRollover?.groups.length) return entries;
  const ids = new Set(entries.map(({ instanceId }) => instanceId));
  const shown = new Map<string, string | null>();
  for (const group of instanceRolloverGroups(place.settings)) {
    const { instanceIds, name } = group;
    const on = accountsOn(place, instanceIds)
      .map(({ instanceId }) => instanceId)
      .filter((id) => ids.has(id));
    const chosen = on.filter((id) => selected.includes(id));
    const start = groupStart(place, on[0] ?? instanceIds[0]!);
    const listed = chosen.length > 0 ? chosen : [on.includes(start) ? start : on[0]];
    for (const id of instanceIds) shown.set(id, listed.includes(id) ? name : null);
  }
  return entries.flatMap((entry) => {
    const displayName = shown.get(entry.instanceId);
    return displayName === undefined
      ? [entry]
      : displayName === null
        ? []
        : [{ ...entry, displayName }];
  });
}

/** `resolveNewThreadModelSelection` for web, where a group starts on its first ready account. */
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
