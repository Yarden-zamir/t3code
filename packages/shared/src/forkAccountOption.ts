/**
 * Fork: the model option "Account". Its value names one account of the group on purpose, for one
 * start or one change. The server applies it and stores only the account. The composer of that
 * thread holds it until then, and everything that remembers a selection drops it here.
 */
import type {
  ProviderOptionChoice,
  ProviderOptionDescriptor,
  ProviderOptionSelection,
} from "@t3tools/contracts/model";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";

export const ACCOUNT_OPTION_ID = "t3:account";
export const ANY_ACCOUNT = "any";

export const namedAccount = ({
  options,
}: Pick<ModelSelection, "options">): ProviderInstanceId | undefined => {
  const value = options?.find(({ id }) => id === ACCOUNT_OPTION_ID)?.value;
  return typeof value === "string" && value !== ANY_ACCOUNT
    ? ProviderInstanceId.make(value)
    : undefined;
};

/** `selection` with `account` named on purpose, for a caller that knows no option. */
export const nameAccount = (
  selection: ModelSelection,
  account: ProviderInstanceId,
): ModelSelection => ({
  ...selection,
  options: [
    ...(withoutNamedAccount(selection).options ?? []),
    { id: ACCOUNT_OPTION_ID, value: account },
  ],
});

/** What may be remembered, stored or taken along to another thread. */
export function withoutNamedAccount<Selection extends Pick<ModelSelection, "options">>(
  selection: Selection,
): Selection {
  if (!selection.options?.some(({ id }) => id === ACCOUNT_OPTION_ID)) return selection;
  const { options: _, ...rest } = selection;
  const options = selection.options.filter(({ id }) => id !== ACCOUNT_OPTION_ID);
  return (options.length === 0 ? rest : { ...rest, options }) as Selection;
}

/** `selection` as the thread stores it once the server applied the named account. */
export const onNamedAccount = (selection: ModelSelection): ModelSelection => ({
  ...withoutNamedAccount(selection),
  instanceId: namedAccount(selection) ?? selection.instanceId,
});

/** Another model in the same composer keeps the account that a person named there. */
export function withSameAccount(next: ModelSelection, previous: ModelSelection): ModelSelection {
  const named = namedAccount(previous);
  return named === undefined || next.instanceId !== previous.instanceId
    ? next
    : nameAccount(next, named);
}

type Account = ProviderOptionChoice & { readonly disabled?: boolean };
/** An account that a person cannot name now. Its description, or its name, says why. */
export const isDisabledChoice = (choice: Account | undefined): boolean => choice?.disabled === true;

/** Whether `value` is the first choice of "Account": what happens without one, so nobody stores it. */
export const isDefaultAccount = (
  descriptor: ProviderOptionDescriptor,
  value: string | boolean | undefined,
): boolean =>
  descriptor.id === ACCOUNT_OPTION_ID &&
  descriptor.type === "select" &&
  descriptor.options[0]?.id === value;

/** What a control says for a model that has no other option, so that its label is never empty. */
export const accountOnlyLabel = (descriptors: ReadonlyArray<ProviderOptionDescriptor>): string => {
  const [only, ...others] = descriptors;
  return only?.id === ACCOUNT_OPTION_ID && only.type === "select" && others.length === 0
    ? (only.options[0]?.label ?? "")
    : "";
};

/** An account that left the group stays the choice until a person makes another, never silently. */
export function withMissingAccount(
  descriptor: ProviderOptionDescriptor,
  selections: ReadonlyArray<ProviderOptionSelection> | null | undefined,
): ProviderOptionDescriptor {
  if (descriptor.id !== ACCOUNT_OPTION_ID || descriptor.type !== "select") return descriptor;
  const named = namedAccount({ options: selections ?? [] });
  if (named === undefined || descriptor.options.some(({ id }) => id === named)) return descriptor;
  const missing: Account = { id: named, label: named, disabled: true };
  return { ...descriptor, options: [...descriptor.options, missing] };
}
