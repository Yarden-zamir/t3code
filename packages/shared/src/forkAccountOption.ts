/**
 * Fork: the model option "Account". Its value names one account of the group on purpose. Without
 * it, a stored account means any account of its group. A thread that started never stores it.
 */
import type { ProviderOptionDescriptor, ProviderOptionSelection } from "@t3tools/contracts/model";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";

export const ACCOUNT_OPTION_ID = "t3:account";
export const ANY_ACCOUNT = "any";

/** Options to remember for later threads: a named account is for one thread. */
export function withoutAccountOption<
  Options extends ReadonlyArray<ProviderOptionSelection> | undefined,
>(options: Options): Options | Array<ProviderOptionSelection> {
  return options?.some(({ id }) => id === ACCOUNT_OPTION_ID)
    ? options.filter(({ id }) => id !== ACCOUNT_OPTION_ID)
    : options;
}

export const namesAccount = ({ options }: Pick<ModelSelection, "options">): boolean =>
  options?.some(({ id }) => id === ACCOUNT_OPTION_ID) === true;

/** Drops the named account of each selection that a new draft starts with. */
export const withoutNamedAccounts = <Selections extends Partial<Record<string, ModelSelection>>>(
  selections: Selections,
): Selections =>
  Object.values(selections).some((selection) => selection && namesAccount(selection))
    ? (Object.fromEntries(
        Object.entries(selections).map(([key, selection]) => {
          if (selection === undefined) return [key, selection];
          const { options, ...rest } = selection;
          const others = withoutAccountOption(options ?? []);
          return [key, others.length === 0 ? rest : { ...rest, options: others }];
        }),
      ) as Selections)
    : selections;

/** `selection` on the account that it names, as the server stores it once the message is sent. */
export function onNamedAccount(selection: ModelSelection): ModelSelection {
  const named = selection.options?.find(({ id }) => id === ACCOUNT_OPTION_ID)?.value;
  if (named === undefined) return selection;
  const { options, instanceId, ...rest } = selection;
  const others = withoutAccountOption(options ?? []);
  return {
    ...rest,
    instanceId:
      typeof named === "string" && named !== ANY_ACCOUNT
        ? ProviderInstanceId.make(named)
        : instanceId,
    ...(others.length === 0 ? {} : { options: others }),
  };
}

/** Another model of the same group keeps the account that a person named. */
export function withSameAccount(next: ModelSelection, previous: ModelSelection): ModelSelection {
  const named = previous.options?.find(({ id }) => id === ACCOUNT_OPTION_ID);
  return named === undefined || next.instanceId !== previous.instanceId || namesAccount(next)
    ? next
    : { ...next, options: [...(next.options ?? []), named] };
}

/** Whether `value` is the first choice of "Account": what happens without one, so nobody stores it. */
export const isDefaultAccount = (
  descriptor: ProviderOptionDescriptor,
  value: string | boolean | undefined,
): boolean =>
  descriptor.id === ACCOUNT_OPTION_ID &&
  descriptor.type === "select" &&
  descriptor.options[0]?.id === value;

/** Keeps a stored choice where the models are listed without the option, so nothing drops it. */
export function withStoredAccount(
  normalized: Array<ProviderOptionSelection> | undefined,
  descriptors: ReadonlyArray<ProviderOptionDescriptor> | null | undefined,
  stored: ReadonlyArray<ProviderOptionSelection>,
): Array<ProviderOptionSelection> | undefined {
  const isListed = descriptors?.some(({ id }) => id === ACCOUNT_OPTION_ID) === true;
  const options = [
    ...(normalized ?? []),
    ...(isListed ? [] : stored.filter(({ id }) => id === ACCOUNT_OPTION_ID)),
  ];
  return options.length > 0 ? options : undefined;
}
