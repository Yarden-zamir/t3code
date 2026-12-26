/** Fork: what a picker knows about the group that a snapshot stands for (`accountPicker.ts`). */
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";

export interface PickerGroup {
  readonly name: string;
  /** The accounts that are on in the project, in the order of the group. */
  readonly instanceIds: ReadonlyArray<ProviderInstanceId>;
  /** What a pick of the group stores, unless the selection names another account of it. */
  readonly entry: ProviderInstanceId;
}
/** Only on this device: a snapshot that stands for the group of its account. */
export type PickerProvider = ServerProvider & { readonly pickerGroup?: PickerGroup };

export const pickerGroupOf = (provider: object): PickerGroup | undefined =>
  (provider as Partial<PickerProvider>).pickerGroup;
