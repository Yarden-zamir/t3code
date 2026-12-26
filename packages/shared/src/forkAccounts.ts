/**
 * Fork: whether an account can take a thread now, and on which account of a group one starts. The
 * same answer for the server, clients and agents.
 */
import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import { TERMINAL_THREAD_INSTANCE_ID } from "@t3tools/contracts/forkTerminalThreads";
import {
  type InstanceRolloverGroup,
  type InstanceRolloverSettings,
  instanceRolloverGroups,
} from "@t3tools/contracts/forkInstanceRollover";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import {
  defaultInstanceIdForDriver,
  type ProviderDriverKind,
  type ProviderInstanceConfigMap,
  ProviderInstanceId,
} from "@t3tools/contracts/providerInstance";
import { isProviderAvailable, type ServerProvider } from "@t3tools/contracts/server";
import {
  resolveProjectProviderInstanceEnabled,
  type ServerSettings,
} from "@t3tools/contracts/settings";

import { ACCOUNT_OPTION_ID, withoutAccountOption } from "./forkAccountOption.ts";
import { exhaustedUsageWindow } from "./usageLimits.ts";

export type AccountState =
  | { readonly kind: "ready" }
  /** `windowId` is the used-up limit that resets last. Without `until`, one of them names no reset. */
  | { readonly kind: "full"; readonly windowId: string; readonly until?: string }
  | { readonly kind: "signed-out" }
  /** The provider does not say whether it is signed in. */
  | { readonly kind: "unknown-sign-in" }
  | { readonly kind: "checking" }
  | { readonly kind: "not-installed" }
  | { readonly kind: "unavailable" }
  | { readonly kind: "off" };

/** Asks again at each reset, because the account stays full while another limit is used up. */
function fullState(
  provider: ServerProvider,
  now: number,
  model: string | null,
): Extract<AccountState, { readonly kind: "full" }> | undefined {
  let full: Extract<AccountState, { readonly kind: "full" }> | undefined;
  for (let at = now; ;) {
    const window = exhaustedUsageWindow(provider, at, model);
    if (window === undefined) return full;
    const reset = Date.parse(window.resetsAt ?? "");
    if (window.resetsAt === undefined || !(reset > at)) {
      return { kind: "full", windowId: window.id };
    }
    full = { kind: "full", windowId: window.id, until: window.resetsAt };
    at = reset;
  }
}

/** Without a model, only the limits count that stop the whole account. */
export function accountState(
  provider: ServerProvider | undefined,
  now: number,
  model: string | null = null,
): AccountState {
  if (provider === undefined) return { kind: "checking" };
  if (!provider.enabled || provider.status === "disabled") return { kind: "off" };
  if (!isProviderAvailable(provider)) return { kind: "unavailable" };
  if (!provider.installed) {
    const pending = provider.status === "warning" && provider.auth.status === "unknown";
    return { kind: pending ? "checking" : "not-installed" };
  }
  if (provider.auth.status === "unauthenticated") return { kind: "signed-out" };
  const full = fullState(provider, now, model);
  if (full !== undefined) return full;
  return { kind: provider.auth.status === "authenticated" ? "ready" : "unknown-sign-in" };
}

const offersModel = (provider: ServerProvider, model: string): boolean =>
  provider.models.some(
    (entry) =>
      entry.unavailableReason === undefined &&
      (entry.slug === model || entry.aliases?.includes(model) === true),
  );

/** Whether `provider` can take a thread on `model` now, by its own report. The switch asks this too. */
export function hasRoom(provider: ServerProvider | undefined, model: string, now: number): boolean {
  return (
    provider !== undefined &&
    accountState(provider, now, model).kind === "ready" &&
    offersModel(provider, model)
  );
}

/**
 * Whether the id names an account: one with its own settings entry, or the built-in one of a
 * provider that this server has. A terminal thread runs on no account.
 */
export const isAccount = (
  instanceId: ProviderInstanceId,
  instances: ProviderInstanceConfigMap,
  providers: ReadonlyArray<ServerProvider>,
): boolean =>
  instanceId !== TERMINAL_THREAD_INSTANCE_ID &&
  (Object.hasOwn(instances, instanceId) ||
    providers.some(
      (provider) =>
        provider.instanceId === instanceId &&
        defaultInstanceIdForDriver(provider.driver) === instanceId,
    ));

/**
 * The accounts outside every group, for the page and for agents: each with its own settings entry,
 * and each that is on and installed. Those that are off come last.
 */
export function ungroupedAccounts(
  settings: {
    readonly instanceRollover: InstanceRolloverSettings;
    readonly providerInstances: ProviderInstanceConfigMap;
  },
  providers: ReadonlyArray<ServerProvider>,
): ReadonlyArray<readonly [ProviderInstanceId, ProviderDriverKind]> {
  const instances = settings.providerInstances;
  const grouped = new Set(instanceRolloverGroups(settings).flatMap((group) => group.instanceIds));
  const accounts = new Map<ProviderInstanceId, ProviderDriverKind>();
  const off = new Map<ProviderInstanceId, ProviderDriverKind>();
  for (const provider of providers) {
    const { instanceId, driver } = provider;
    if (Object.hasOwn(instances, instanceId) || (provider.enabled && provider.installed))
      (accountState(provider, 0).kind === "off" ? off : accounts).set(instanceId, driver);
  }
  // An entry whose provider has not answered yet is an account too.
  for (const [id, { driver }] of Object.entries(instances)) {
    const instanceId = ProviderInstanceId.make(id);
    if (!off.has(instanceId)) accounts.set(instanceId, driver);
  }
  return [...accounts, ...off].filter(
    ([instanceId]) => instanceId !== TERMINAL_THREAD_INSTANCE_ID && !grouped.has(instanceId),
  );
}

type AccountSettings = Pick<
  ServerSettings,
  "instanceRollover" | "providerInstances" | "projectSettingsOverrides"
>;

/** The group of an account, also while the switch is off. */
export const accountGroupOf = (
  settings: Pick<ServerSettings, "instanceRollover" | "providerInstances">,
  instanceId: ProviderInstanceId,
): InstanceRolloverGroup | undefined =>
  instanceRolloverGroups(settings).find(({ instanceIds }) => instanceIds.includes(instanceId));

export interface AccountStart {
  readonly instanceId: ProviderInstanceId;
  /** False when no account of the group can take the thread now. */
  readonly hasRoom: boolean;
}

/**
 * Where a new thread on this group starts: the first account in its order with room for `model`.
 * Else the first that takes the thread later, because a signed-out one never would. An account
 * that is off in the project is never chosen. Without a model, only the limits of the account count.
 */
export function accountStart(input: {
  readonly settings: AccountSettings;
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly projectId: ProjectId | null;
  readonly group: Pick<InstanceRolloverGroup, "instanceIds">;
  readonly selected: ProviderInstanceId;
  readonly model: string | null;
  readonly now: number;
}): AccountStart {
  const { settings, model, now, selected } = input;
  const accounts = input.group.instanceIds
    .filter((id) => resolveProjectProviderInstanceEnabled(settings, input.projectId, id))
    .map((instanceId) => {
      const provider = input.providers.find((entry) => entry.instanceId === instanceId);
      return { instanceId, provider, state: accountState(provider, now, model).kind };
    });
  const free = accounts.find(({ provider, state }) =>
    model === null ? state === "ready" : hasRoom(provider, model, now),
  );
  if (free !== undefined) return { instanceId: free.instanceId, hasRoom: true };
  const later = accounts.find(
    ({ provider, state }) =>
      (state === "full" || state === "checking" || state === "unknown-sign-in") &&
      (model === null || !provider?.models.length || offersModel(provider, model)),
  );
  const isOn = accounts.some(({ instanceId }) => instanceId === selected);
  return {
    instanceId: later?.instanceId ?? (isOn ? selected : accounts[0]?.instanceId) ?? selected,
    hasRoom: false,
  };
}

/**
 * The account that `selection` runs on, without the option "Account". The server asks this once,
 * when a thread or a turn starts. A thread that started keeps its account unless one is named.
 */
export function resolveAccountSelection(input: {
  readonly settings: AccountSettings;
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly projectId: ProjectId | null;
  readonly selection: ModelSelection;
  /** `prefer`: like `new`, and stays on the selected account while that one has room. */
  readonly thread: "new" | "prefer" | "started";
  readonly now: number;
}): ModelSelection {
  const { selection, thread, now } = input;
  const { instanceId: selected, model } = selection;
  const named = selection.options?.find(({ id }) => id === ACCOUNT_OPTION_ID)?.value;
  const group = accountGroupOf(input.settings, selected);
  const provider = input.providers.find((entry) => entry.instanceId === selected);
  const keeps =
    group === undefined ||
    thread === "started" ||
    (thread === "prefer" &&
      resolveProjectProviderInstanceEnabled(input.settings, input.projectId, selected) &&
      hasRoom(provider, model, now));
  const instanceId =
    group?.instanceIds.find((id) => id === named) ??
    (keeps ? selected : accountStart({ ...input, group, selected, model }).instanceId);
  if (named === undefined)
    return instanceId === selected ? selection : { ...selection, instanceId };
  const { options: _, ...rest } = selection;
  const options = withoutAccountOption(selection.options ?? []);
  return { ...rest, instanceId, ...(options.length === 0 ? {} : { options }) };
}

/** The provider that a new thread on `selection` starts on, for the limits that it would meet. */
export function startingProvider(
  input: {
    readonly providers: ReadonlyArray<ServerProvider>;
    readonly now: number;
    readonly settings?: AccountSettings;
    readonly projectId?: ProjectId | null;
  },
  selection: ModelSelection,
): ServerProvider | undefined {
  const { settings, providers, now, projectId = null } = input;
  const { instanceId } =
    settings === undefined
      ? selection
      : resolveAccountSelection({ settings, providers, now, projectId, selection, thread: "new" });
  return providers.find((provider) => provider.instanceId === instanceId);
}
