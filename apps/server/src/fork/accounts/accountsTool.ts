import { TrimmedNonEmptyString, NonNegativeInt } from "@t3tools/contracts/baseSchemas";
import {
  type AccountEdit,
  InstanceRolloverGroupId,
  instanceRolloverGroups,
} from "@t3tools/contracts/forkInstanceRollover";
import {
  OrchestratorMcpEnvironmentTarget,
  OrchestratorMcpFailure,
} from "@t3tools/contracts/orchestratorMcp";
import {
  defaultInstanceIdForDriver,
  ProviderInstanceId,
} from "@t3tools/contracts/providerInstance";
import { accountState, isListedAccount } from "@t3tools/shared/forkAccounts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";

import * as Environment from "../../environment/ServerEnvironment.ts";
import * as McpClientInput from "../../mcp/McpClientInput.ts";
import type { toolkitRegistration } from "../../mcp/McpHttpServer.ts";
import * as McpInvocationContext from "../../mcp/McpInvocationContext.ts";
import * as McpToolAccess from "../../mcp/McpToolAccess.ts";
import * as ThreadManagementService from "../../orchestration-v2/ThreadManagementService.ts";
import * as ProviderAuthService from "../../provider/ProviderAuthService.ts";
import * as ProviderRegistry from "../../provider/ProviderRegistry.ts";
import * as ServerSettings from "../../serverSettings.ts";
import * as Accounts from "./Accounts.ts";

const Account = Schema.Struct({
  instanceId: ProviderInstanceId,
  name: Schema.String,
  state: Schema.String,
  until: Schema.optionalKey(Schema.String),
  /** Parts that this account does not share with the first one of its group. */
  notShared: Schema.optionalKey(Schema.Array(Schema.String)),
  sharingFailed: Schema.optionalKey(Schema.String),
});

const AccountsTool = Tool.make("t3_accounts", {
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  description:
    "Read or change provider accounts and their groups. At a usage limit, a thread goes on with the next account of its group. add: a new Claude account beside instanceId; a person then signs in at Settings > Accounts. share: restore its shared files. rename: instanceId or groupId. move: into groupId at position (0 is first). leave: out of its group. sign_out and remove ask a person first.",
  parameters: Schema.Struct({
    environmentId: OrchestratorMcpEnvironmentTarget,
    action: Schema.Literals([
      "read",
      "add",
      "share",
      "rename",
      "move",
      "leave",
      "sign_out",
      "remove",
    ]),
    instanceId: Schema.optional(ProviderInstanceId),
    groupId: Schema.optional(InstanceRolloverGroupId),
    name: Schema.optional(TrimmedNonEmptyString),
    folder: Schema.optional(TrimmedNonEmptyString),
    position: Schema.optional(NonNegativeInt),
  }),
  success: Schema.Struct({
    /** Whether threads change their account by themselves. */
    switching: Schema.optionalKey(Schema.Boolean),
    groups: Schema.optionalKey(
      Schema.Array(
        Schema.Struct({
          groupId: InstanceRolloverGroupId,
          name: Schema.String,
          accounts: Schema.Array(Account),
        }),
      ),
    ),
    ungrouped: Schema.optionalKey(Schema.Array(Account)),
    /** The change is saved, and only the list after it is missing. */
    readFailed: Schema.optionalKey(Schema.String),
    added: Schema.optionalKey(ProviderInstanceId),
  }),
  dependencies: [
    Accounts.Accounts,
    Environment.ServerEnvironment,
    McpInvocationContext.McpInvocationContext,
    ProviderAuthService.ProviderAuthService,
    ProviderRegistry.ProviderRegistry,
    ServerSettings.ServerSettingsService,
    ThreadManagementService.ThreadManagementService,
  ],
}).annotate(Tool.Destructive, true);

type Input = typeof AccountsTool.parametersSchema.Type;

const invalid = (message: string) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message });
const orInvalid = <A, E extends { readonly message: string }, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(Effect.mapError((error) => invalid(error.message)));

const read = Effect.gen(function* () {
  const settings = yield* orInvalid((yield* ServerSettings.ServerSettingsService).getSettings);
  const providers = yield* (yield* ProviderRegistry.ProviderRegistry).getProviders;
  const sharing = yield* orInvalid((yield* Accounts.Accounts).sharing);
  const now = DateTime.toEpochMillis(yield* DateTime.now);
  const account = (instanceId: ProviderInstanceId) => {
    const provider = providers.find((candidate) => candidate.instanceId === instanceId);
    const state = accountState(provider, now);
    const shared = sharing.find((entry) => entry.instanceId === instanceId);
    const notShared = shared?.parts.flatMap(({ part, state }) =>
      state === "shared" ? [] : [part],
    );
    return {
      instanceId,
      name: provider?.displayName ?? instanceId,
      state: state.kind,
      ...(state.kind === "full" && state.until !== undefined ? { until: state.until } : {}),
      ...(notShared === undefined || notShared.length === 0 ? {} : { notShared }),
      ...(shared?.failed === undefined ? {} : { sharingFailed: shared.failed }),
    };
  };
  const groups = instanceRolloverGroups(settings);
  const grouped = new Set(groups.flatMap(({ instanceIds }) => instanceIds));
  return {
    switching: settings.instanceRollover.enabled,
    groups: groups.map(({ id, name, instanceIds }) => ({
      groupId: id,
      name,
      accounts: instanceIds.map(account),
    })),
    ungrouped: providers.flatMap((provider) =>
      !grouped.has(provider.instanceId) &&
      isListedAccount(provider, Object.hasOwn(settings.providerInstances, provider.instanceId))
        ? [account(provider.instanceId)]
        : [],
    ),
  };
});

/** What an agent sees after a change that is saved, whatever the list says then. */
const readAfter = read.pipe(Effect.catch((error) => Effect.succeed({ readFailed: error.message })));

const editOf = (input: Input): AccountEdit | string => {
  const { action, instanceId, groupId, name, position } = input;
  if (action === "rename") {
    if (name === undefined || (instanceId === undefined) === (groupId === undefined))
      return "rename needs a name and exactly one of instanceId or groupId.";
    return instanceId === undefined
      ? { type: "rename-group", group: groupId!, name }
      : { type: "rename", instanceId, name };
  }
  if (instanceId === undefined) return `${action} needs an instanceId.`;
  if (action === "leave") return { type: "leave", instanceId };
  if (groupId === undefined) return "move needs a groupId.";
  return {
    type: "place",
    instanceId,
    group: groupId,
    ...(position === undefined ? {} : { position }),
  };
};

/** Nothing happens before a person said yes to this one change of this one account. */
const askPerson = Effect.fn("AccountsTool.askPerson")(function* (
  action: "sign_out" | "remove",
  instanceId: ProviderInstanceId,
) {
  const providers = yield* (yield* ProviderRegistry.ProviderRegistry).getProviders;
  const name =
    providers.find((provider) => provider.instanceId === instanceId)?.displayName ?? instanceId;
  const { label } = yield* (yield* Environment.ServerEnvironment).getDescriptor;
  const answer = yield* McpClientInput.askApproval({
    key: "account",
    state: `${action} ${instanceId}`,
    message:
      action === "sign_out"
        ? `Sign out of "${name}" on ${label}? This stops running threads that use this sign-in.`
        : `Remove the account "${name}" from T3 Code on ${label}? Its folder and its sign-in stay on the disk.`,
  });
  if (answer === "accepted") return;
  return yield* new OrchestratorMcpFailure({
    code: "capability_denied",
    message:
      answer === "asked"
        ? "Waiting for approval."
        : answer === "unavailable"
          ? "This needs the approval of a person, and this client cannot ask one. Ask the user to do it at Settings > Accounts."
          : "The user did not approve this. Do not ask again.",
  });
});

const change = Effect.fn("AccountsTool.change")(function* <E, R>(
  input: Input,
  check: Effect.Effect<unknown, E, R>,
) {
  const accounts = yield* Accounts.Accounts;
  const { action, instanceId, name, folder } = input;
  const context = yield* McpInvocationContext.McpInvocationContext;
  const descriptor = yield* (yield* Environment.ServerEnvironment).getDescriptor;
  if (descriptor.environmentId !== context.environmentId)
    return yield* new OrchestratorMcpFailure({
      code: "capability_denied",
      message: "This credential belongs to another environment.",
    });
  if (action === "rename" || action === "move" || action === "leave") {
    const edit = editOf(input);
    if (typeof edit === "string") return yield* invalid(edit);
    yield* orInvalid(accounts.edit(edit));
    return yield* readAfter;
  }
  if (instanceId === undefined) return yield* invalid(`${action} needs an instanceId.`);
  if (action === "add") {
    if (name === undefined) return yield* invalid("add needs a name.");
    const added = yield* orInvalid(
      accounts.add({ with: instanceId, name, ...(folder === undefined ? {} : { folder }) }),
    );
    return { ...(yield* readAfter), added: added.instanceId };
  }
  if (action === "share") {
    yield* orInvalid(accounts.share(instanceId));
    return yield* readAfter;
  }
  const settings = yield* ServerSettings.ServerSettingsService;
  if (action === "sign_out") {
    yield* askPerson(action, instanceId);
    // The answer can take hours. The caller may have lost its rights since.
    yield* check;
    const auth = yield* ProviderAuthService.ProviderAuthService;
    yield* auth.logout({ instanceId }).pipe(Effect.mapError((error) => invalid(error.detail)));
    return yield* readAfter;
  }
  const entry = (yield* orInvalid(settings.getSettings)).providerInstances[instanceId];
  if (entry === undefined || defaultInstanceIdForDriver(entry.driver) === instanceId)
    return yield* invalid(
      `${instanceId} is no added account. A built-in one can only be turned off in Settings > Providers.`,
    );
  yield* askPerson("remove", instanceId);
  yield* check;
  yield* orInvalid(settings.updateProviderInstance({ operation: "remove", instanceId }));
  return yield* readAfter;
});

export const AccountsToolkit = Toolkit.make(AccountsTool);
export const accountsHandlers = McpToolAccess.toLayer(AccountsToolkit, {
  t3_accounts: McpToolAccess.either(
    (input: Input) => input.action === "read",
    McpToolAccess.reads((_input: Input) => read),
    McpToolAccess.writesEnvironment((input: Input, check) => change(input, check)),
  ),
});

export const registerAccounts = (register: typeof toolkitRegistration) =>
  register(AccountsToolkit, accountsHandlers);
