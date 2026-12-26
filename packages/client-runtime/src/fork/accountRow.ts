/**
 * Fork: the row "Account" of a model picker, the same on every client: the account in use with its
 * state, and the others of its group. A choice is a pick of that provider instance.
 */
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { accountGroupOf, accountStateIn, type GroupPlace } from "@t3tools/shared/forkAccounts";
import { type M, msg } from "gt-i18n";

import { resolveProviderInstanceDisplayName } from "../state/providerInstanceDisplay.ts";
import type { PhoneList } from "./accountPicker.ts";
import { accountStatus } from "./accounts.ts";
import { resetTimeText } from "./instanceRolloverNotice.ts";

interface RowInput extends GroupPlace {
  readonly selection: Pick<ModelSelection, "instanceId" | "model"> | null;
  readonly now: number;
  readonly resolve: M;
}

export function accountRow(input: RowInput & { readonly timeOf: (iso: string) => string }) {
  const { settings, providers, selection, now, timeOf, resolve } = input;
  const group = selection && accountGroupOf(settings, selection.instanceId);
  if (!group || !settings) return undefined;
  const accounts = group.instanceIds.map((instanceId) => {
    const provider = providers.find((candidate) => candidate.instanceId === instanceId);
    const state = accountStateIn(input, instanceId, now, selection.model);
    const { displayName } = provider ?? settings.providerInstances[instanceId] ?? {};
    return {
      instanceId,
      name: resolveProviderInstanceDisplayName({ instanceId, driver: group.driver, displayName }),
      status: resolve(accountStatus(state, timeOf)),
      canRun: provider !== undefined && state.kind !== "off" && state.kind !== "signed-out",
    };
  });
  return {
    label: resolve(msg({ context: "which account runs the thread" })`Account`),
    current: accounts.find(({ instanceId }) => instanceId === selection.instanceId)!,
    note:
      settings.instanceRollover.enabled && accounts.length > 1
        ? resolve(msg("Goes on with the next account when full."))
        : undefined,
    accounts,
  };
}

/** The row as a menu of a phone. `lists` has every account, also those listed as one group. */
export function accountMenu<
  Model extends { readonly selection: ModelSelection; readonly isDefault: boolean },
>(
  input: RowInput & { readonly lists: ReadonlyArray<PhoneList<Model>>; readonly locale: string },
  onPick: (model: Model) => void,
) {
  const { selection, lists, locale, now } = input;
  const row = accountRow({ ...input, timeOf: (iso) => resetTimeText(iso, now, locale) });
  if (row === undefined) return undefined;
  const { label, current, note } = row;
  return {
    label,
    value: `${current.name} (${current.status})`,
    choices: row.accounts.map(({ instanceId, name, status, canRun }) => {
      const selected = instanceId === current.instanceId;
      const models = lists.find(({ providerKey }) => providerKey === instanceId)?.models ?? [];
      const model =
        models.find((candidate) => candidate.selection.model === selection?.model) ??
        models.find(({ isDefault }) => isDefault) ??
        models[0];
      return {
        id: instanceId as string,
        label: name,
        description: selected && note !== undefined ? `${status}. ${note}` : status,
        disabled: !canRun || model === undefined,
        selected,
        onPress: () => {
          if (model !== undefined && !selected) onPick(model);
        },
      };
    }),
  };
}
