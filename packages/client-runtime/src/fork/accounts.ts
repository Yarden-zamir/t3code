/**
 * Fork: what the accounts page shows, the same on every client: one card for each group, one row
 * for each account with its state and one hint, and what a person can do there.
 */
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ExecutionEnvironmentPlatformOs } from "@t3tools/contracts/environment";
import {
  type AccountEdit,
  type AccountSharing,
  type InstanceRolloverGroupId,
  instanceRolloverGroups,
} from "@t3tools/contracts/forkInstanceRollover";
import { PROVIDER_DISPLAY_NAMES } from "@t3tools/contracts/model";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import {
  defaultInstanceIdForDriver,
  ProviderDriverKind,
  type ProviderInstanceId,
} from "@t3tools/contracts/providerInstance";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import type { ServerProvider } from "@t3tools/contracts/server";
import type { ServerSettings } from "@t3tools/contracts/settings";
import {
  type AccountState,
  accountState,
  hasRoom,
  ungroupedAccounts,
} from "@t3tools/shared/forkAccounts";
import { resolveNewThreadModelSelection } from "@t3tools/shared/usageLimits";
import * as Effect from "effect/Effect";
import * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { type Msg, msg } from "gt-i18n";

import type * as EnvironmentRegistry from "../connection/registry.ts";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
} from "../state/runtime.ts";
import { ACCOUNTS_COPY as COPY } from "./accountsCopy.ts";

type Text = string | Msg;
const CLAUDE = ProviderDriverKind.make("claudeAgent");
type AccountSettings = Pick<
  ServerSettings,
  "instanceRollover" | "providerInstances" | "defaultModelSelection" | "fallbackModelSelection"
>;

/** The switch for several machines: null while they differ. */
export const rolloverSwitchValue = (
  machines: ReadonlyArray<{ readonly settings: Pick<ServerSettings, "instanceRollover"> }>,
): boolean | null => {
  const values = new Set(machines.map(({ settings }) => settings.instanceRollover.enabled));
  return values.size === 1 ? values.has(true) : null;
};

type Start = Pick<ModelSelection, "instanceId" | "model">;

/**
 * Where a new thread on this machine starts. `lastUsed` is what this device would take without a
 * default model on the machine. A project can have a default of its own.
 */
export const newThreadStart = (input: {
  readonly settings: AccountSettings;
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly lastUsed: Start | null;
  readonly now: number;
}): Start | null =>
  input.settings.defaultModelSelection == null
    ? input.lastUsed
    : resolveNewThreadModelSelection({
        defaultSelection: input.settings.defaultModelSelection,
        fallbackSelection: input.settings.fallbackModelSelection ?? null,
        providers: input.providers,
        now: input.now,
      }).selection;

export type AccountTone = "ready" | "waiting" | "attention" | "muted";

export interface AccountRow {
  readonly instanceId: ProviderInstanceId;
  readonly name: string;
  readonly driver: ProviderDriverKind;
  readonly email: string | undefined;
  readonly state: AccountState;
  readonly tone: AccountTone;
  readonly status: Text;
  readonly hint: Text;
  /** The one button that the row shows. */
  readonly button: "sign-in" | "share" | undefined;
  /** What the menu of the row offers, in this order. */
  readonly actions: ReadonlyArray<AccountAction>;
}

export interface AccountAction {
  readonly id: string;
  readonly title: Text;
  readonly destructive?: true;
  /** For a change of the groups. The other ids are for the client: see `AccountRow.actions`. */
  readonly edit?: AccountEdit;
}

export interface AccountGroup {
  readonly id: InstanceRolloverGroupId;
  readonly name: string;
  readonly driver: ProviderDriverKind;
  readonly rows: ReadonlyArray<AccountRow>;
  /** Names of accounts that go on at API prices when their limit is reached. */
  readonly extraUsage: ReadonlyArray<string>;
}

export interface AccountsView {
  readonly groups: ReadonlyArray<AccountGroup>;
  readonly ungrouped: ReadonlyArray<AccountRow>;
}

const LIMIT_HINTS: Readonly<Record<string, Text>> = {
  five_hour: msg("5-hour limit used up"),
  seven_day: msg("Weekly limit used up"),
  primary: msg("5-hour limit used up"),
  secondary: msg("Weekly limit used up"),
  monthly_spend: msg("Monthly limit used up"),
};

/** What an account does not share with the first one of its group, when that matters to a person. */
function sharingProblem(
  sharing: AccountSharing | undefined,
): { readonly status: Text; readonly hint: Text; readonly repairable: boolean } | undefined {
  if (sharing === undefined) return undefined;
  if (sharing.failed !== undefined) {
    return {
      status: msg("Ready, but its files could not be shared"),
      hint: sharing.failed,
      repairable: true,
    };
  }
  const stateOf = (name: string) => sharing.parts.find(({ part }) => part === name)?.state;
  const repairable = sharing.parts.some(({ state }) => state === "free" || state === "own");
  const conversations = stateOf("projects");
  if (conversations === "own-conversations" || conversations === "elsewhere") {
    return {
      status: msg("Ready, with its own conversations"),
      hint: msg("A thread that moves here gets a copy of its messages"),
      repairable,
    };
  }
  if (conversations === "free") {
    return {
      status: msg("Ready, but not shared yet"),
      hint: msg`It does not know the conversations of ${{ account: sharing.firstName }} yet`,
      repairable,
    };
  }
  const settings = stateOf("settings.json");
  if (settings !== undefined && settings !== "shared") {
    return {
      status: msg("Ready, with its own settings"),
      hint: msg`Hooks and permissions can differ from ${{ account: sharing.firstName }}`,
      repairable,
    };
  }
  return repairable
    ? {
        status: msg("Ready, with some files of its own"),
        hint: msg`Its skills or instructions can differ from ${{ account: sharing.firstName }}`,
        repairable,
      }
    : undefined;
}

export const accountStatus = (state: AccountState, timeOf: (iso: string) => string): Text => {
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

const TONES: Readonly<Record<AccountState["kind"], AccountTone>> = {
  ready: "ready",
  full: "waiting",
  "signed-out": "muted",
  "unknown-sign-in": "muted",
  checking: "muted",
  "not-installed": "attention",
  unavailable: "attention",
  off: "muted",
};

/** The whole page of one machine. `timeOf` writes a reset time as the client does elsewhere. */
export function accountsView(input: {
  readonly settings: AccountSettings;
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly sharing: ReadonlyArray<AccountSharing>;
  readonly start: Start | null;
  readonly now: number;
  readonly timeOf: (iso: string) => string;
  /** The system of the machine. Windows shares no folders. */
  readonly os: ExecutionEnvironmentPlatformOs;
  /** For a client where a group starts on one account: the hint of that one while it is full. */
  readonly fullStartHint?: Text;
}): AccountsView {
  const { settings, providers, sharing, start, now, timeOf, os, fullStartHint } = input;
  const switching = settings.instanceRollover.enabled;
  const stored = instanceRolloverGroups(settings);
  const providerOf = (instanceId: ProviderInstanceId) =>
    providers.find((provider) => provider.instanceId === instanceId);
  const nameOf = (instanceId: ProviderInstanceId, driver: ProviderDriverKind) =>
    providerOf(instanceId)?.displayName ??
    settings.providerInstances[instanceId]?.displayName ??
    PROVIDER_DISPLAY_NAMES[driver] ??
    driver;
  // The limits of the model count for the account that new threads start on.
  const stateOf = (instanceId: ProviderInstanceId) =>
    accountState(
      providerOf(instanceId),
      now,
      instanceId === start?.instanceId ? start.model : null,
    );

  const row = (
    instanceId: ProviderInstanceId,
    driver: ProviderDriverKind,
    members: ReadonlyArray<ProviderInstanceId>,
    group: InstanceRolloverGroupId | null,
  ): AccountRow => {
    const provider = providerOf(instanceId);
    const state = stateOf(instanceId);
    const position = members.indexOf(instanceId);
    // Where the threads of a full account go, by the rule and in the order of the switch.
    const takesOver =
      switching &&
      fullStartHint === undefined &&
      start !== null &&
      members.includes(start.instanceId) &&
      stateOf(start.instanceId).kind === "full"
        ? members.find(
            (member) =>
              member !== start.instanceId && hasRoom(providerOf(member), start.model, now),
          )
        : undefined;
    const problem =
      state.kind === "ready"
        ? sharingProblem(sharing.find((entry) => entry.instanceId === instanceId))
        : undefined;
    const hint = (): Text => {
      const starts = instanceId === start?.instanceId;
      switch (state.kind) {
        case "ready":
          if (starts) return msg("New threads start here now");
          if (takesOver === instanceId && start !== null)
            return msg`Takes new threads while ${{ account: nameOf(start.instanceId, driver) }} is full`;
          if (problem !== undefined) return problem.hint;
          return switching && members.length > 1
            ? msg("Takes over when another account is full")
            : msg("Used when you choose it for a thread");
        case "full":
          if (starts && switching && members.length > 1 && fullStartHint !== undefined)
            return fullStartHint;
          if (starts && takesOver === undefined) return msg("New threads start here and wait");
          return (
            LIMIT_HINTS[state.windowId] ??
            (starts
              ? msg`Its limit for ${{ model: start.model }} is used up`
              : msg("Its limit is used up"))
          );
        case "signed-out":
          return starts
            ? msg("New threads start here, so sign in first")
            : msg("Not used until you sign in");
        case "unknown-sign-in":
          return starts
            ? msg("New threads start here now")
            : msg("No thread goes on here by itself");
        case "checking":
          return msg("T3 Code asks the provider");
        case "not-installed":
        case "unavailable":
          return provider?.message ?? msg("See Providers for the reason");
        case "off":
          return msg("Turn it on in Providers");
      }
    };
    const canAuthenticate = provider?.setup?.canAuthenticate === true;
    const place = (position: number): AccountEdit | undefined =>
      group === null ? undefined : { type: "place", instanceId, group, position };
    const action = (
      show: boolean,
      id: string,
      title: Text,
      edit?: AccountEdit,
    ): ReadonlyArray<AccountAction> =>
      show ? [{ id, title, ...(edit === undefined ? {} : { edit }) }] : [];
    return {
      instanceId,
      driver,
      name: nameOf(instanceId, driver),
      email: state.kind === "signed-out" ? undefined : provider?.auth.email?.trim() || undefined,
      state,
      tone: problem === undefined ? TONES[state.kind] : "attention",
      status: problem?.status ?? accountStatus(state, timeOf),
      hint: hint(),
      button:
        state.kind === "signed-out" && canAuthenticate
          ? "sign-in"
          : problem?.repairable === true
            ? "share"
            : undefined,
      actions: [
        ...action(position > 0, "up", msg("Move up"), place(position - 1)),
        ...action(
          group !== null && position < members.length - 1,
          "down",
          msg("Move down"),
          place(position + 1),
        ),
        ...stored.flatMap((other) =>
          action(
            other.driver === driver && other.id !== group,
            `place:${other.id}`,
            msg`Move to ${{ group: other.name }}`,
            { type: "place", instanceId, group: other.id },
          ),
        ),
        ...action(group === null, "start", msg("Start a group"), { type: "start", instanceId }),
        ...action(group !== null, "leave", msg("Take out of the group"), {
          type: "leave",
          instanceId,
        }),
        // In every state: it is also the way back for an account that did not start again.
        ...action(position > 0 && driver === CLAUDE && os !== "windows", "share", COPY.shareAgain),
        ...action(true, "rename", msg("Rename…")),
        ...action(true, "settings", msg("Open its settings")),
        ...action(
          canAuthenticate && (state.kind === "ready" || state.kind === "full"),
          "sign-out",
          msg("Sign out"),
        ),
        ...(instanceId === defaultInstanceIdForDriver(driver)
          ? []
          : [{ id: "remove", title: msg("Remove…"), destructive: true } as const]),
      ],
    };
  };

  return {
    groups: stored.map(({ id, name, driver, instanceIds }) => {
      const rows = instanceIds.map((instanceId) => row(instanceId, driver, instanceIds, id));
      return {
        id,
        name,
        driver,
        rows,
        extraUsage: rows.flatMap(({ instanceId, name }) =>
          providerOf(instanceId)?.usageLimits?.extraUsage === true ? [name] : [],
        ),
      };
    }),
    ungrouped: ungroupedAccounts(settings, providers).map(([instanceId, driver]) =>
      row(instanceId, driver, [instanceId], null),
    ),
  };
}

/** The accounts commands of a client, and what each account shares, read again on a change. */
export function createAccountsAtoms<R, ER>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry.EnvironmentRegistry | R, ER>,
  settingsValueAtom: (environmentId: EnvironmentId) => Atom.Atom<ServerSettings | null>,
) {
  const inputs = Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get) => {
      const settings = get(settingsValueAtom(environmentId));
      return JSON.stringify([
        settings?.instanceRollover.groups,
        Object.entries(settings?.providerInstances ?? {}).map(([id, instance]) => [
          id,
          instance.displayName,
          instance.config,
        ]),
      ]);
    }).pipe(Atom.withLabel(`fork:accounts:inputs:${environmentId}`)),
  );
  const sharing = createEnvironmentRpcQueryAtomFamily(runtime, {
    label: "fork:accounts:sharing",
    tag: WS_METHODS.accountsSharing,
    refreshTrigger: ({ environmentId }) => inputs(environmentId),
  });

  // Also after a failure, which can leave some links.
  const readSharing = (
    { environmentId }: { readonly environmentId: EnvironmentId },
    registry: AtomRegistry.AtomRegistry,
  ) => Effect.sync(() => registry.refresh(sharing({ environmentId, input: {} })));

  return {
    accountsSharing: sharing,
    inspectAccount: createEnvironmentRpcCommand(runtime, {
      label: "fork:accounts:inspect",
      tag: WS_METHODS.accountsInspect,
    }),
    addAccount: createEnvironmentRpcCommand(runtime, {
      label: "fork:accounts:add",
      tag: WS_METHODS.accountsAdd,
      onSettled: readSharing,
    }),
    shareAccount: createEnvironmentRpcCommand(runtime, {
      label: "fork:accounts:share",
      tag: WS_METHODS.accountsShare,
      onSettled: readSharing,
    }),
    editAccounts: createEnvironmentRpcCommand(runtime, {
      label: "fork:accounts:edit",
      tag: WS_METHODS.accountsEdit,
    }),
  };
}

export {
  accountFailureText,
  accountInput,
  type AccountLook,
  addedAccount,
  createAccountLooker,
  NO_LOOK,
} from "./accountLooker.ts";
export { resetTimeText } from "./instanceRolloverNotice.ts";
