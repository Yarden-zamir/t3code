import {
  accountResets,
  pickerGroupOf,
  pickerProviders,
} from "@t3tools/client-runtime/fork/accountPicker";
import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import type { UnifiedSettings } from "@t3tools/contracts/settings";
import { useMessages } from "gt-react";

import type { MessageResolver } from "../i18n/messages";
import { providerInstanceEntriesFor, type ProviderInstanceEntry } from "../providerInstances";
import { formatUpcomingTimestamp } from "../timestampFormat";
import { useNowAfterDeadlines } from "./useDeadline";

function accountGroupEntries(
  providers: ReadonlyArray<ServerProvider>,
  settings: UnifiedSettings,
  projectId: ProjectId | null,
  running: ProviderInstanceId | null | undefined,
  now: number,
  resolve: MessageResolver,
): ReadonlyArray<ProviderInstanceEntry> {
  const { timestampFormat } = settings;
  const shown = pickerProviders({
    settings,
    providers,
    projectId,
    running,
    now,
    resolve,
    timeOf: (iso) => formatUpcomingTimestamp(iso, timestampFormat, now, undefined, resolve),
  });
  const entries = providerInstanceEntriesFor(shown, settings, projectId);
  if (shown === providers) return entries;
  // A group is on while one of its accounts is, also under the id of one that is off.
  return entries.map((entry) => {
    const group = pickerGroupOf(entry.snapshot);
    return group === undefined ? entry : { ...entry, enabled: group.instanceIds.length > 0 };
  });
}

/**
 * Fork: `providerInstanceEntriesFor` for what starts a thread, with each group of accounts as one
 * choice. `running` is the account of a thread that started, which it
 * keeps, and null for a draft. A default or a schedule leaves it out.
 */
export function useAccountGroupEntries(
  providers: ReadonlyArray<ServerProvider>,
  settings: UnifiedSettings,
  projectId: ProjectId | null,
  running?: ProviderInstanceId | null,
): ReadonlyArray<ProviderInstanceEntry> {
  const resolve = useMessages();
  const now = useNowAfterDeadlines(accountResets(settings, providers));
  return accountGroupEntries(providers, settings, projectId, running, now, resolve);
}
