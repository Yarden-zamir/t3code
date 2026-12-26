import { useAtomValue } from "@effect/atom-react";
import { onePerGroup } from "@t3tools/client-runtime/fork/accountPicker";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";

import type { ProviderInstanceEntry } from "../providerInstances";
import { serverEnvironment } from "../state/server";

export interface GroupPickerProps {
  readonly environmentId: EnvironmentId | null;
  readonly activeInstanceId: ProviderInstanceId;
  readonly selectedModels?: ReadonlyArray<Pick<ModelSelection, "instanceId">>;
  readonly instanceEntries: ReadonlyArray<ProviderInstanceEntry>;
}

/** Fork: where a picker looks at a group. Its entries already follow the project. */
export const useGroupPlace = ({ environmentId, instanceEntries }: GroupPickerProps) => ({
  settings: useAtomValue(serverEnvironment.configValueAtom(environmentId))?.settings,
  providers: instanceEntries.map(({ snapshot, enabled }) => ({ ...snapshot, enabled })),
});

/** The entries of a picker, with one for each group of accounts. */
export const useOneEntryPerGroup = (props: GroupPickerProps) =>
  onePerGroup(
    useGroupPlace(props),
    props.instanceEntries,
    props.selectedModels?.map(({ instanceId }) => instanceId) ?? [props.activeInstanceId],
    ({ instanceId }) => instanceId,
    (entry, { name }) => ({ ...entry, displayName: name }),
  );

/** An open tab whose account left the list, because another one of its group is active now. */
export const shownTab = <Tab extends string>(
  entries: ReadonlyArray<ProviderInstanceEntry>,
  tab: Tab,
  active: Tab,
): Tab =>
  tab === "favorites" || entries.some((entry) => String(entry.instanceId) === tab) ? tab : active;
