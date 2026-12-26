/**
 * Fork: a group of accounts as one entry of the model picker, the same on every client. Each
 * account of a group looks like the group under its own id, so a stored account is always found.
 * A picker then lists one of them with `onePerGroup`. The server chooses the account that runs.
 */
import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import {
  type InstanceRolloverGroup,
  instanceRolloverGroups,
} from "@t3tools/contracts/forkInstanceRollover";
import { PROVIDER_DISPLAY_NAMES, type ProviderOptionDescriptor } from "@t3tools/contracts/model";
import type { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider, ServerProviderModel } from "@t3tools/contracts/server";
import type { ServerSettings } from "@t3tools/contracts/settings";
import { ACCOUNT_OPTION_ID, ANY_ACCOUNT } from "@t3tools/shared/forkAccountOption";
import {
  type AccountFit,
  type AccountState,
  groupFits,
  startingFit,
} from "@t3tools/shared/forkAccounts";
import { type M, type Msg, msg } from "gt-i18n";

import type { EnvironmentThreadShell } from "../state/shell.ts";
import { resetTimeText } from "./instanceRolloverNotice.ts";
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
  /**
   * The account of a thread that started, or null while it can start anywhere. Undefined for a
   * default or a schedule: those mean the group, so they offer no option "Account".
   */
  readonly running: ProviderInstanceId | null | undefined;
  readonly now: number;
  readonly resolve: M;
  readonly timeOf: (iso: string) => string;
  /** Writes the state into the name of a choice, for menus that show no second line. */
  readonly inline?: boolean;
}

type AccountOption = Extract<ProviderOptionDescriptor, { readonly type: "select" }>;

/** The model option "Account". Its first choice is what happens without a choice. */
function accountOption(input: PickerInput, group: InstanceRolloverGroup, model: string) {
  const { running, resolve, timeOf } = input;
  const fits = groupFits(input, group.instanceIds, { model });
  const nameOf = (id: ProviderInstanceId) => accountNameOf(input, id, group.driver);
  const choice = (id: string, name: string, description: string, disabled = false) => ({
    id,
    ...(input.inline === true
      ? { label: resolve(msg`${{ name }} (${{ state: description }})`) }
      : { label: name, description }),
    ...(disabled ? { disabled } : {}),
  });
  const account = ({ instanceId, state, obstacle }: AccountFit) => {
    const status =
      instanceId === running
        ? msg("This thread runs here")
        : obstacle === "model"
          ? msg("Does not offer this model")
          : obstacle === "off" && state.kind !== "off"
            ? msg("Off in this project")
            : accountStatus(state, timeOf);
    const isDisabled = obstacle !== undefined && instanceId !== running;
    return choice(instanceId, nameOf(instanceId), resolve(status), isDisabled);
  };
  const own = fits.find(({ instanceId }) => instanceId === running);
  const any = () => {
    const { instanceId, hasRoom, state, obstacle } = startingFit(fits, group.instanceIds[0]!);
    const name = nameOf(instanceId);
    if (hasRoom) {
      return choice(
        ANY_ACCOUNT,
        resolve(msg({ context: "any account of a group" })`Any`),
        resolve(msg`Starts on ${{ account: name }} now`),
      );
    }
    const waits = state.kind === "full" && obstacle === undefined;
    return choice(
      ANY_ACCOUNT,
      resolve(msg("Any, no room now")),
      resolve(
        !waits
          ? msg`Starts on ${{ account: name }}`
          : state.until === undefined
            ? msg`Starts on ${{ account: name }} and waits`
            : msg`Starts on ${{ account: name }} and waits until ${{ time: timeOf(state.until) }}`,
      ),
    );
  };
  const options = own
    ? [account(own), ...fits.filter((fit) => fit !== own).map(account)]
    : [any(), ...fits.map(account)];
  // One account leaves nothing to choose, but the picker still says when it has no room.
  return fits.length > 1 || (!own && !fits.some(({ hasRoom }) => hasRoom))
    ? ({
        id: ACCOUNT_OPTION_ID,
        label: resolve(msg({ context: "model option: which account runs the thread" })`Account`),
        type: "select",
        options,
        currentValue: options[0]!.id,
      } satisfies AccountOption)
    : undefined;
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
    const fits = groupFits(input, instanceIds, null);
    const shown = find(own ?? startingFit(fits, first).instanceId) ?? find(first);
    if (shown === undefined) continue;
    const on = fits.flatMap(({ instanceId, obstacle }) => (obstacle === "off" ? [] : [instanceId]));
    const pickerGroup = { name: group.name, instanceIds: on, entry: own ?? on[0] ?? first };
    const withOption = (model: ServerProviderModel): ServerProviderModel => {
      const option = running === undefined ? undefined : accountOption(input, group, model.slug);
      if (option === undefined) return model;
      const optionDescriptors = [...(model.capabilities?.optionDescriptors ?? []), option];
      return { ...model, capabilities: { ...model.capabilities, optionDescriptors } };
    };
    for (const instanceId of instanceIds) {
      const provider = find(instanceId);
      if (provider === undefined) continue;
      const models = provider.models.length > 0 ? provider.models : shown.models;
      const { accentColor: _color, customIcon: _icon, ...look } = shown;
      const { accentColor, customIcon } = find(first) ?? shown;
      views.set(instanceId, {
        ...look,
        ...(accentColor === undefined ? {} : { accentColor }),
        ...(customIcon === undefined ? {} : { customIcon }),
        instanceId,
        displayName: group.name,
        models: models.map(withOption),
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
  const shown = entries.filter((entry) => {
    const group = pickerGroupOf("snapshot" in entry ? (entry.snapshot as object) : entry);
    if (group === undefined) return true;
    const chosen = group.instanceIds.filter((id) => selected.includes(id));
    return chosen.length > 0 ? chosen.includes(entry.instanceId) : entry.instanceId === group.entry;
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

const pickerConfigs = new WeakMap<object, Map<string, object>>();

/**
 * `config` with the providers of a picker. The same config gives the same object until an account
 * gets room again, because both phone apps cache the models of a config by its identity.
 */
export function pickerConfig<
  Config extends Pick<PickerInput, "settings" | "providers"> | null | undefined,
>(
  config: Config,
  input: Pick<PickerInput, "projectId" | "running" | "resolve" | "inline"> & {
    readonly locale: string;
  },
): Config {
  // An older server sends no settings.
  if (!config?.settings?.instanceRollover?.groups.length) return config;
  // oxlint-disable-next-line effecttsgo/global-date -- a render asks, outside any Effect runtime
  const now = Date.now();
  const { projectId, running, locale } = input;
  const passed = accountResets(config.settings, config.providers).filter((reset) => reset <= now);
  const key = JSON.stringify([projectId, String(running), locale, passed.length]);
  let views = pickerConfigs.get(config);
  if (views === undefined) pickerConfigs.set(config, (views = new Map()));
  let view = views.get(key);
  if (view === undefined) {
    const { settings, providers } = config;
    const timeOf = (iso: string) => resetTimeText(iso, now, locale);
    view = {
      ...config,
      providers: pickerProviders({ ...input, settings, providers, now, timeOf }),
    };
    views.set(key, view);
  }
  return view as Config;
}

/** `PickerInput.running` of a thread: null for a draft, undefined where no thread is meant. */
export const runningAccount = (
  thread:
    | (Pick<EnvironmentThreadShell, "modelSelection" | "latestRun" | "itemCount"> & {
        readonly runtime?: unknown;
      })
    | null
    | undefined,
): ProviderInstanceId | null | undefined =>
  thread && (thread.latestRun !== null || thread.itemCount > 0 || thread.runtime)
    ? thread.modelSelection.instanceId
    : thread === undefined
      ? undefined
      : null;
