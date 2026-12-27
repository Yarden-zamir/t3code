/**
 * Fork: the row "Account" of a model picker, as data: the account in use with its state, and the
 * others of its group. A choice is a pick of that provider instance.
 */
import { accountStatus } from "@t3tools/client-runtime/fork/accounts";
import { resolveProviderInstanceDisplayName } from "@t3tools/client-runtime/state/provider-instance-display";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { accountGroupOf, accountStateIn, type GroupPlace } from "@t3tools/shared/forkAccounts";
import { msg } from "gt-react";

import type { MessageResolver } from "../i18n/messages";

export function accountRow(
  input: GroupPlace & {
    readonly selection: Pick<ModelSelection, "instanceId" | "model"> | null;
    readonly now: number;
    readonly resolve: MessageResolver;
    readonly timeOf: (iso: string) => string;
  },
) {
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
