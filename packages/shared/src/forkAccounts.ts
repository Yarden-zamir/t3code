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
import type { ProviderOptionSelection } from "@t3tools/contracts/model";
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

import { namedAccount, withoutNamedAccount } from "./forkAccountOption.ts";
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

/** Why an account can take no thread with this selection, now or later. */
export type AccountObstacle =
  | "off"
  | "signed-out"
  | "not-installed"
  | "unavailable"
  | "model"
  | "options";

export interface AccountFit {
  readonly instanceId: ProviderInstanceId;
  readonly state: AccountState;
  /** Absent for a full account: it takes the thread later. */
  readonly obstacle: AccountObstacle | undefined;
  /** Whether it takes the thread now, by its own report. */
  readonly hasRoom: boolean;
}
type Wanted = Pick<ModelSelection, "model" | "options">;

const modelOf = (provider: ServerProvider | undefined, model: string) =>
  provider?.models.find(
    (entry) =>
      entry.unavailableReason === undefined &&
      (entry.slug === model || entry.aliases?.includes(model) === true),
  );

const offersOption = (
  provider: ServerProvider | undefined,
  model: string,
  { id, value }: ProviderOptionSelection,
): boolean => {
  const option = modelOf(provider, model)?.capabilities?.optionDescriptors?.find(
    (descriptor) => descriptor.id === id,
  );
  return option?.type === "select"
    ? option.options.some((choice) => choice.id === value)
    : option !== undefined;
};

/**
 * What each account of a group can do for `wanted`, in the order of the group. A new thread, the
 * switch at a limit, an account named on purpose and the picker all ask this. An option that no
 * account offers is a stale one and hinders none. Without `wanted`, only the account counts.
 */
export function accountFits(input: {
  readonly instanceIds: ReadonlyArray<ProviderInstanceId>;
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly isOn: (instanceId: ProviderInstanceId) => boolean;
  readonly wanted: Wanted | null;
  readonly now: number;
}): ReadonlyArray<AccountFit> {
  const { wanted, now } = input;
  const accounts = input.instanceIds.map((instanceId) => ({
    instanceId,
    provider: input.providers.find((entry) => entry.instanceId === instanceId),
  }));
  const options = (wanted?.options ?? []).filter(
    (option) =>
      option.value !== false &&
      accounts.some(({ provider }) => offersOption(provider, wanted!.model, option)),
  );
  return accounts.map(({ instanceId, provider }) => {
    const state = accountState(provider, now, wanted?.model ?? null);
    const offered = wanted === null || modelOf(provider, wanted.model) !== undefined;
    const obstacle = ((): AccountObstacle | undefined => {
      if (!input.isOn(instanceId)) return "off";
      switch (state.kind) {
        case "off":
        case "signed-out":
        case "not-installed":
        case "unavailable":
          return state.kind;
      }
      // Before its first answer, an account lists no model.
      if (wanted === null || !provider?.models.length) return undefined;
      if (!offered) return "model";
      return options.every((option) => offersOption(provider, wanted.model, option))
        ? undefined
        : "options";
    })();
    const hasRoom = obstacle === undefined && offered && state.kind === "ready";
    return { instanceId, state, obstacle, hasRoom };
  });
}

interface StartInput {
  readonly settings: AccountSettings;
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly projectId: ProjectId | null;
  readonly now: number;
}

export const groupFits = (
  { settings, providers, projectId, now }: StartInput,
  instanceIds: ReadonlyArray<ProviderInstanceId>,
  wanted: Wanted | null,
): ReadonlyArray<AccountFit> =>
  accountFits({
    instanceIds,
    providers,
    isOn: (id) => resolveProjectProviderInstanceEnabled(settings, projectId, id),
    wanted,
    now,
  });

/**
 * Where a new thread starts: the first account of the group with room. Else the first that takes
 * it later, because a signed-out one never would. Else `selected`, which then says what is wrong.
 */
export const startingFit = (
  fits: ReadonlyArray<AccountFit>,
  selected: ProviderInstanceId,
): AccountFit =>
  fits.find((fit) => fit.hasRoom) ??
  fits.find((fit) => fit.obstacle === undefined) ??
  fits.find((fit) => fit.instanceId === selected && fit.obstacle !== "off") ??
  fits.find((fit) => fit.obstacle !== "off") ??
  fits[0]!;

export type AccountResolution =
  | { readonly selection: ModelSelection }
  | {
      readonly refused: ProviderInstanceId;
      readonly obstacle: AccountObstacle | "not-in-group";
    };

/**
 * The account that a start or a change runs on. A named one is used or refused, and a full one
 * waits. Without one, a started thread keeps its `own`, and another thread does while that has
 * room. Everything else means the group. Its cases are the table in `forkAccounts.test.ts`.
 */
export function resolveAccountSelection(
  input: StartInput & {
    readonly selection: ModelSelection;
    readonly own?: { readonly instanceId: ProviderInstanceId; readonly started: boolean };
  },
): AccountResolution {
  const { own } = input;
  const named = namedAccount(input.selection);
  const selection = withoutNamedAccount(input.selection);
  const selected = selection.instanceId;
  const group = accountGroupOf(input.settings, selected)?.instanceIds;
  // Naming the account that it has anyway asks for nothing.
  const isAsked =
    named !== undefined &&
    !(own?.started === true && named === own.instanceId) &&
    !(group === undefined && named === selected);
  if (isAsked) {
    const fit = groupFits(input, group ?? [selected], selection).find(
      ({ instanceId }) => instanceId === named,
    );
    const obstacle = fit === undefined ? "not-in-group" : fit.obstacle;
    return obstacle === undefined
      ? { selection: { ...selection, instanceId: named } }
      : { refused: named, obstacle };
  }
  if (group === undefined) return { selection };
  const isOwn = own !== undefined && group.includes(own.instanceId);
  const fits = isOwn && own.started ? [] : groupFits(input, group, selection);
  const stays =
    isOwn && (own.started || fits.some((fit) => fit.hasRoom && fit.instanceId === own.instanceId));
  const instanceId = stays ? own.instanceId : startingFit(fits, selected).instanceId;
  return { selection: instanceId === selected ? selection : { ...selection, instanceId } };
}

/** The provider that a new thread on `selection` starts on, for the limits that it would meet. */
export function startingProvider(
  input: Omit<StartInput, "settings" | "projectId"> & {
    readonly settings?: AccountSettings;
    readonly projectId?: ProjectId | null;
  },
  selection: ModelSelection,
): ServerProvider | undefined {
  const { settings, projectId = null, providers, now } = input;
  const plain = withoutNamedAccount(selection);
  const resolved =
    settings === undefined
      ? undefined
      : resolveAccountSelection({ settings, projectId, providers, now, selection: plain });
  const { instanceId } = resolved && "selection" in resolved ? resolved.selection : plain;
  return providers.find((provider) => provider.instanceId === instanceId);
}
