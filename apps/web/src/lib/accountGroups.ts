import { onePerGroup } from "@t3tools/client-runtime/fork/accountPicker";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";

interface PickerProps<Entry> {
  readonly activeInstanceId: ProviderInstanceId;
  readonly selectedModels?: ReadonlyArray<{ readonly instanceId: ProviderInstanceId }>;
  readonly instanceEntries: ReadonlyArray<Entry>;
}

/** Fork: the props of a model picker that lists each group of accounts once. */
export const withOneEntryPerGroup = <
  Entry extends { readonly instanceId: ProviderInstanceId },
  Props extends PickerProps<Entry>,
>(
  props: Props & PickerProps<Entry>,
) => ({
  ...props,
  instanceEntries: onePerGroup<Entry>(
    props.instanceEntries,
    props.selectedModels?.map(({ instanceId }) => instanceId) ?? [props.activeInstanceId],
  ),
});
