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

export interface AccountFit {
  readonly instanceId: ProviderInstanceId;
  readonly state: AccountState;
  /** Why this account cannot take the thread, now or later. Absent for a full one, which waits. */
  readonly obstacle?: "off" | "off-in-project" | "signed-out" | "missing" | "model" | "options";
  /** Its report, its models or its sign-in are not known yet, so one that is known goes first. */
  readonly isUnknown: boolean;
  /** Whether it takes the thread now, by its own report. */
  readonly hasRoom: boolean;
}

export interface AccountInput {
  readonly settings: AccountSettings;
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly projectId: ProjectId | null;
  /** The folder of the thread, whose own models count there. */
  readonly cwd: string | null;
  /** Without a selection, only the account counts. */
  readonly selection: Pick<ModelSelection, "model" | "options"> | null;
  readonly now: number;
}

const modelIn = (models: ServerProvider["models"] | undefined, model: string) =>
  models?.find(
    (entry) =>
      entry.unavailableReason === undefined &&
      (entry.slug === model || entry.aliases?.includes(model) === true),
  );

type Model = ServerProvider["models"][number] | undefined;
const offers = (model: Model, { id, value }: ProviderOptionSelection): boolean => {
  const option = model?.capabilities?.optionDescriptors?.find((descriptor) => descriptor.id === id);
  return option?.type === "select"
    ? option.options.some((choice) => choice.id === value)
    : option !== undefined;
};

/**
 * What each account can do for the selection, in the order given. A start, the switch at a limit,
 * a move and the picker all ask this. A model or an option that no account lists hinders none: it
 * is a custom or an outdated one.
 */
export function accountFits(
  { settings, providers, projectId, cwd, selection, now }: AccountInput,
  instanceIds: ReadonlyArray<ProviderInstanceId>,
): ReadonlyArray<AccountFit> {
  const accounts = instanceIds.map((instanceId) => {
    const provider = providers.find((entry) => entry.instanceId === instanceId);
    const folder = provider?.workspaceSnapshots?.find((snapshot) => snapshot.cwd === cwd);
    const models = folder?.models ?? provider?.models ?? [];
    const model = selection === null ? undefined : modelIn(models, selection.model);
    return { instanceId, provider, folder, models, model };
  });
  const isListed = accounts.some(({ model }) => model !== undefined);
  const isOfFolder = accounts.some(
    ({ provider, model }) => model !== undefined && !modelIn(provider?.models, model.slug),
  );
  const options = (selection?.options ?? []).filter(
    (option) => option.value !== false && accounts.some(({ model }) => offers(model, option)),
  );
  return accounts.map(({ instanceId, provider, folder, models, model }) => {
    const state = accountState(provider, now, selection?.model ?? null);
    const lacksModel = isListed && model === undefined;
    const isModelUnknown =
      lacksModel &&
      (models.length === 0 ||
        folder?.modelsPending === true ||
        (isOfFolder && folder?.models === undefined));
    const obstacle = ((): AccountFit["obstacle"] => {
      if (state.kind === "off" || state.kind === "signed-out") return state.kind;
      if (!resolveProjectProviderInstanceEnabled(settings, projectId, instanceId))
        return "off-in-project";
      if (state.kind === "not-installed" || state.kind === "unavailable") return "missing";
      if (lacksModel) return isModelUnknown ? undefined : "model";
      return options.every((option) => offers(model, option)) ? undefined : "options";
    })();
    const isUnknown =
      isModelUnknown || state.kind === "checking" || state.kind === "unknown-sign-in";
    return {
      instanceId,
      state,
      ...(obstacle === undefined ? {} : { obstacle }),
      isUnknown,
      hasRoom: obstacle === undefined && !isUnknown && state.kind === "ready",
    };
  });
}

/**
 * Where a thread starts: the first account with room, else the first full one, else the first that
 * is not known yet. Else the first that is on, which then says what is wrong.
 */
export const startingFit = (fits: ReadonlyArray<AccountFit>): AccountFit =>
  fits.find((fit) => fit.hasRoom) ??
  fits.find((fit) => fit.obstacle === undefined && !fit.isUnknown) ??
  fits.find((fit) => fit.obstacle === undefined) ??
  fits.find((fit) => fit.obstacle !== "off" && fit.obstacle !== "off-in-project") ??
  fits[0]!;

/** The account of a thread that exists. An agent's empty one stays on it only while it has room. */
export interface OwnAccount {
  readonly instanceId: ProviderInstanceId;
  readonly started: boolean;
}

/**
 * The one rule for each start and each message. A started thread keeps its account for every
 * instance of the same group. Everything else means the group, and takes `startingFit`. Its cases
 * are the table in `forkAccounts.test.ts`.
 */
export function accountFor(
  input: Omit<AccountInput, "selection"> & { readonly selection: ModelSelection },
  own?: OwnAccount,
): ModelSelection {
  const { selection } = input;
  const group = accountGroupOf(input.settings, selection.instanceId)?.instanceIds;
  if (group === undefined) return selection;
  const isOwn = own !== undefined && group.includes(own.instanceId);
  const fits = isOwn && own.started ? [] : accountFits(input, group);
  const stays =
    isOwn && (own.started || fits.some((fit) => fit.hasRoom && fit.instanceId === own.instanceId));
  const instanceId = stays ? own.instanceId : startingFit(fits).instanceId;
  return instanceId === selection.instanceId ? selection : { ...selection, instanceId };
}

/** Whether `instanceId`, or for a thread that did not start another one of its group, is on. */
export function isAccountOn(
  settings: AccountSettings,
  projectId: ProjectId,
  instanceId: ProviderInstanceId,
  own?: OwnAccount,
): boolean {
  const group = accountGroupOf(settings, instanceId)?.instanceIds ?? [instanceId];
  const asked = own?.started === true && group.includes(own.instanceId) ? [own.instanceId] : group;
  return asked.some((id) => resolveProjectProviderInstanceEnabled(settings, projectId, id));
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
      : accountFor({ settings, providers, now, projectId, cwd: null, selection });
  return providers.find((provider) => provider.instanceId === instanceId);
}
