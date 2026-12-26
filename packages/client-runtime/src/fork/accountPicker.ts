/**
 * Fork: a group of accounts as one entry of the model picker, the same on every client. Each
 * account of a group looks like the group under its own id, so a stored account is always found.
 * A picker then lists one of them with `onePerGroup`. The server chooses the account that runs.
 */
import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import { instanceRolloverGroups } from "@t3tools/contracts/forkInstanceRollover";
import { PROVIDER_DISPLAY_NAMES } from "@t3tools/contracts/model";
import type { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerConfig, ServerProvider } from "@t3tools/contracts/server";
import type { ServerSettings } from "@t3tools/contracts/settings";
import { accountFits, type AccountState, startingFit } from "@t3tools/shared/forkAccounts";
import { type Msg, msg } from "gt-i18n";

import type { EnvironmentThreadShell } from "../state/models.ts";
import { pickerGroupOf, type PickerProvider } from "./pickerGroup.ts";

export const accountStatus = (
  state: AccountState,
  timeOf: (iso: string) => string,
): string | Msg => {
  switch (state.kind) {
    case "ready":
      return msg({ context: "an account that can take a thread" })`Ready`;
    case "full":
      return state.until === undefined
        ? msg({ context: "an account that reached its limit" })`Full`
        : msg`Full until ${{ time: timeOf(state.until) }}`;
    case "signed-out":
      return msg("Signed out");
    case "unknown-sign-in":
      return msg("Sign-in not known");
    case "checking":
      return msg("Checking…");
    case "not-installed":
      return msg("Not installed");
    case "unavailable":
      return msg("Not available");
    case "off":
      return msg({ context: "an account that is turned off" })`Off`;
  }
};

/** The name of one account, also before its provider answers. */
export const accountNameOf = (
  {
    providers,
    settings,
  }: {
    readonly providers: ReadonlyArray<ServerProvider>;
    readonly settings: Pick<ServerSettings, "providerInstances">;
  },
  instanceId: ProviderInstanceId,
  driver: ProviderDriverKind,
): string =>
  providers.find((provider) => provider.instanceId === instanceId)?.displayName ??
  settings.providerInstances[instanceId]?.displayName ??
  PROVIDER_DISPLAY_NAMES[driver] ??
  driver;

interface PickerInput {
  readonly settings: Pick<
    ServerSettings,
    "instanceRollover" | "providerInstances" | "projectSettingsOverrides"
  >;
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly projectId: ProjectId | null;
  /** The account of a thread that started, which it keeps. Without one, the group can start. */
  readonly running?: ProviderInstanceId | null;
  readonly now: number;
}

/** The providers of a picker: the accounts of a group look like the group. */
export function pickerProviders(input: PickerInput): ReadonlyArray<ServerProvider> {
  const { settings, providers, running } = input;
  if (settings.instanceRollover.groups.length === 0) return providers;
  const views = new Map<ProviderInstanceId, PickerProvider>();
  const find = (id: ProviderInstanceId) => providers.find(({ instanceId }) => instanceId === id);
  for (const group of instanceRolloverGroups(settings)) {
    const { instanceIds } = group;
    const first = instanceIds[0]!;
    const own = instanceIds.find((id) => id === running);
    const fits = accountFits({ ...input, cwd: null, selection: null }, instanceIds);
    const shown = find(own ?? startingFit(fits).instanceId) ?? find(first);
    if (shown === undefined) continue;
    const on = fits.flatMap(({ instanceId, obstacle }) =>
      obstacle === "off" || obstacle === "off-in-project" ? [] : [instanceId],
    );
    // The account of a start, so that the thread most often runs what the pick stored.
    const pickerGroup = { name: group.name, instanceIds: on, entry: shown.instanceId };
    for (const instanceId of instanceIds) {
      const provider = find(instanceId);
      if (provider === undefined) continue;
      const { accentColor: _color, customIcon: _icon, ...look } = shown;
      const { accentColor, customIcon } = find(first) ?? shown;
      views.set(instanceId, {
        ...look,
        ...(accentColor === undefined ? {} : { accentColor }),
        ...(customIcon === undefined ? {} : { customIcon }),
        instanceId,
        displayName: group.name,
        models: provider.models.length > 0 ? provider.models : shown.models,
        pickerGroup,
      });
    }
  }
  return views.size === 0
    ? providers
    : providers.map((provider) => views.get(provider.instanceId) ?? provider);
}

/** One entry for each group: the selected account of it, or the one that a pick stores. */
export function onePerGroup<Entry extends { readonly instanceId: ProviderInstanceId }>(
  entries: ReadonlyArray<Entry>,
  selected: ReadonlyArray<ProviderInstanceId | undefined>,
): ReadonlyArray<Entry> {
  const listed = new Set(entries.map(({ instanceId }) => instanceId));
  const shown = entries.filter((entry) => {
    const group = pickerGroupOf("snapshot" in entry ? (entry.snapshot as object) : entry);
    if (group === undefined) return true;
    const chosen = group.instanceIds.filter((id) => selected.includes(id) && listed.has(id));
    if (chosen.length > 0) return chosen.includes(entry.instanceId);
    // A list that has one per group already stays as it is, also when that one is not the entry.
    const kept = [group.entry, ...group.instanceIds].find((id) => listed.has(id));
    return entry.instanceId === kept;
  });
  return shown.length === entries.length ? entries : shown;
}

/** When the state of an account in a group can change without a new report. */
export const accountResets = (
  settings: Pick<ServerSettings, "instanceRollover" | "providerInstances">,
  providers: ReadonlyArray<ServerProvider>,
): ReadonlyArray<number> => {
  if (settings.instanceRollover.groups.length === 0) return [];
  const grouped = new Set(instanceRolloverGroups(settings).flatMap((group) => group.instanceIds));
  return providers
    .filter(({ instanceId }) => grouped.has(instanceId))
    .flatMap(({ usageLimits }) => usageLimits?.windows ?? [])
    .flatMap(({ usedPercent, resetsAt }) => {
      const reset = Date.parse(resetsAt ?? "");
      return (usedPercent ?? 0) >= 100 && Number.isFinite(reset) ? [reset] : [];
    });
};

export * from "./groupFavorites.ts";
export { pickerGroupOf } from "./pickerGroup.ts";

/** What says whether a thread started: imported history has items before it has a run. */
export type PickerThread = Pick<
  EnvironmentThreadShell,
  "modelSelection" | "latestRun" | "itemCount" | "runtime" | "forkedFrom" | "activeProviderThreadId"
>;

/** The account of a thread that started, as the server decides it, else null. */
export const runningAccount = (thread: PickerThread | null | undefined) =>
  thread &&
  (thread.latestRun ??
    thread.runtime ??
    thread.forkedFrom ??
    thread.activeProviderThreadId ??
    (thread.itemCount > 0 || null)) !== null
    ? thread.modelSelection.instanceId
    : null;

const pickerConfigs = new WeakMap<object, Map<string, object>>();

/**
 * `config` with the providers of a picker. The same config gives the same object until an account
 * gets room again, because both phone apps cache the models of a config by its identity.
 */
export function pickerConfig<
  Config extends Pick<ServerConfig, "settings" | "providers"> | null | undefined,
>(
  config: Config,
  place: { readonly projectId: ProjectId | null; readonly thread?: PickerThread | null } | null,
): Config {
  // An older server sends no settings.
  if (!config?.settings?.instanceRollover?.groups.length) return config;
  // oxlint-disable-next-line effecttsgo/global-date -- a render asks, outside any Effect runtime
  const now = Date.now();
  const projectId = place?.projectId ?? null;
  const running = runningAccount(place?.thread);
  const passed = accountResets(config.settings, config.providers).filter((reset) => reset <= now);
  const key = JSON.stringify([projectId, running, passed.length]);
  let views = pickerConfigs.get(config);
  if (views === undefined) pickerConfigs.set(config, (views = new Map()));
  let view = views.get(key);
  if (view === undefined) {
    const { settings, providers } = config;
    const input = { settings, providers, projectId, running, now };
    const shown = pickerProviders(input);
    // A phone looks the fallback up in the list, where its group stands under the entry.
    const fallback = settings.fallbackModelSelection;
    const group = pickerGroupOf(
      shown.find(({ instanceId }) => instanceId === fallback?.instanceId) ?? {},
    );
    const fallbackModelSelection =
      fallback && group ? { ...fallback, instanceId: group.entry } : fallback;
    view = { ...config, providers: shown, settings: { ...settings, fallbackModelSelection } };
    views.set(key, view);
  }
  return view as Config;
}
