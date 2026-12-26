/** Fork: whether an account can take a thread now. The same answer for clients and agents. */
import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import { TERMINAL_THREAD_INSTANCE_ID } from "@t3tools/contracts/forkTerminalThreads";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import {
  type InstanceRolloverGroup,
  type InstanceRolloverSettings,
  instanceRolloverGroups,
} from "@t3tools/contracts/forkInstanceRollover";
import {
  defaultInstanceIdForDriver,
  type ProviderDriverKind,
  type ProviderInstanceConfigMap,
  ProviderInstanceId,
} from "@t3tools/contracts/providerInstance";
import { isProviderAvailable, type ServerProvider } from "@t3tools/contracts/server";
import { resolveReportedProviderEnabled, type ServerSettings } from "@t3tools/contracts/settings";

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

/** Whether `provider` can take a thread on `model` now, by its own report. The switch asks this too. */
export function hasRoom(provider: ServerProvider | undefined, model: string, now: number): boolean {
  return (
    accountState(provider, now, model).kind === "ready" &&
    provider?.models.some(
      (entry) =>
        entry.unavailableReason === undefined &&
        (entry.slug === model || entry.aliases?.includes(model) === true),
    ) === true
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

/** Where a client looks at a group. */
export interface GroupPlace {
  readonly settings:
    | (Pick<ServerSettings, "instanceRollover" | "providerInstances" | "projectSettingsOverrides"> &
        Partial<Pick<ServerSettings, "providerModelPreferences">>)
    | null
    | undefined;
  readonly providers: ReadonlyArray<ServerProvider>;
  /** Left out where `enabled` of the providers is already the one of the project. */
  readonly projectId?: ProjectId | null;
}

export const accountGroupOf = (
  settings: GroupPlace["settings"],
  instanceId: ProviderInstanceId,
): InstanceRolloverGroup | undefined =>
  // An older server sends no groups.
  settings?.instanceRollover?.groups.length
    ? instanceRolloverGroups(settings).find(({ instanceIds }) => instanceIds.includes(instanceId))
    : undefined;

const isOnIn = ({ settings, projectId }: GroupPlace, provider: ServerProvider): boolean =>
  provider.enabled &&
  provider.status !== "disabled" &&
  (!settings ||
    projectId === undefined ||
    resolveReportedProviderEnabled(settings, projectId, provider));

/** The accounts of a list that are on in the project, in its order. */
export const accountsOn = (place: GroupPlace, instanceIds: ReadonlyArray<ProviderInstanceId>) =>
  instanceIds.flatMap((id) =>
    place.providers.filter((provider) => provider.instanceId === id && isOnIn(place, provider)),
  );

/** The state of an account in the project. */
export function accountStateIn(
  place: GroupPlace,
  instanceId: ProviderInstanceId,
  now: number,
  model: string,
): AccountState {
  const provider = place.providers.find((candidate) => candidate.instanceId === instanceId);
  return provider && !isOnIn(place, provider)
    ? { kind: "off" }
    : accountState(provider, now, model);
}

/** Whether a grouped account has no program to run, so that a send says so before it leaves. */
export const isAccountMissing = (
  { settings, providers }: Omit<GroupPlace, "projectId">,
  id: ProviderInstanceId,
): boolean =>
  accountGroupOf(settings, id) !== undefined &&
  providers.some(
    (entry) => entry.instanceId === id && accountState(entry, 0).kind.startsWith("not-"),
  );

/**
 * Where a thread of a group starts: its first account that is on in the project, installed and
 * signed in for certain. Else the first that may be signed in, else `instanceId`. Only for a pick
 * of the group and the first value of a new draft.
 */
export function groupStart(place: GroupPlace, instanceId: ProviderInstanceId): ProviderInstanceId {
  const usable = accountsOn(
    place,
    accountGroupOf(place.settings, instanceId)?.instanceIds ?? [],
  ).filter((provider) => provider.installed && isProviderAvailable(provider));
  const start =
    usable.find(({ auth }) => auth.status === "authenticated") ??
    usable.find(({ auth }) => auth.status !== "unauthenticated");
  return start?.instanceId ?? instanceId;
}

/**
 * A remembered or default selection as a new draft takes it. A model that the account does not
 * list gives way to its own default one.
 */
export function startSelection<
  Selection extends Pick<ModelSelection, "instanceId" | "model"> | null | undefined,
>(
  config: Omit<GroupPlace, "projectId"> | null | undefined,
  projectId: ProjectId | null | undefined,
  selection: Selection,
): Selection {
  if (!config || !selection || !accountGroupOf(config.settings, selection.instanceId))
    return selection;
  const instanceId = groupStart({ ...config, projectId: projectId ?? null }, selection.instanceId);
  const provider = config.providers.find((candidate) => candidate.instanceId === instanceId);
  const hidden = config.settings?.providerModelPreferences?.[instanceId]?.hiddenModels ?? [];
  const listed = [provider, ...(provider?.workspaceSnapshots ?? [])]
    .flatMap((source) => source?.models ?? [])
    .filter((model) => model.isCustom || !hidden.includes(model.slug));
  const offers = ({ slug, aliases }: (typeof listed)[number]) =>
    slug === selection.model || aliases?.includes(selection.model) === true;
  const own = listed.find(({ isDefault }) => isDefault) ?? listed[0];
  if (own && !listed.some(offers))
    return { ...selection, instanceId, model: own.slug, options: [] };
  return instanceId === selection.instanceId ? selection : { ...selection, instanceId };
}
