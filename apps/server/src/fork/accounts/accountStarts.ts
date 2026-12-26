/**
 * Fork: the account that a command runs on. Every command that starts a thread or a turn passes
 * `ThreadManagementService.dispatch`, so clients, schedules and agents get the same answer there.
 * The rules are in `resolveAccountSelection`. This reads what they need, and words a refusal.
 */
import type { CommandId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type {
  OrchestrationV2ServerCommand,
  OrchestrationV2ThreadProjection,
} from "@t3tools/contracts/orchestrationV2";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { namedAccount, withoutNamedAccount } from "@t3tools/shared/forkAccountOption";
import {
  type AccountObstacle,
  accountGroupOf,
  resolveAccountSelection,
} from "@t3tools/shared/forkAccounts";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import type * as Orchestrator from "../../orchestration-v2/Orchestrator.ts";
import { ThreadManagementProviderInstanceDisabledError } from "../../orchestration-v2/ThreadManagementService.ts";
import * as ProviderRegistry from "../../provider/ProviderRegistry.ts";
import type * as ServerSettings from "../../serverSettings.ts";

type Projection = Pick<OrchestrationV2ThreadProjection, "thread" | "runs">;

const OBSTACLES: Readonly<Record<AccountObstacle | "not-in-group", string>> = {
  off: "is off here. Turn it on in Settings > Providers",
  "signed-out": "is signed out. Sign in to it in Settings > Accounts",
  "not-installed": "is not installed. Install it in Settings > Providers",
  unavailable: "is not available. See Settings > Providers for the reason",
  model: "does not offer this model. Choose another model",
  options: "does not offer the chosen model options. Choose others",
  "not-in-group": "is not in this group any more. Move it back in Settings > Accounts",
};

/** The account of a thread that exists. One with a queued turn goes on where that turn runs. */
const ownAccount = ({ thread, runs }: Projection) => ({
  instanceId:
    runs[0]?.status === "queued" ? runs[0].providerInstanceId : thread.modelSelection.instanceId,
  // A fork and an imported thread go on with a conversation that one account holds.
  started: runs.length > 0 || thread.forkedFrom !== null || thread.activeProviderThreadId !== null,
});

export const makeAccountStarts = Effect.fnUntraced(function* (
  serverSettings: ServerSettings.ServerSettingsService["Service"],
  orchestrator: Pick<Orchestrator.OrchestratorV2["Service"], "getThreadRecords">,
  hasReceipt: (commandId: CommandId) => Effect.Effect<boolean>,
) {
  const readThread = (threadId: ThreadId) =>
    orchestrator.getThreadRecords(threadId, ["runs"], { latestRunLimit: 1 });
  // Test servers without providers run without it.
  const registry = yield* Effect.serviceOption(ProviderRegistry.ProviderRegistry);
  const getProviders = Option.match(registry, {
    onNone: () => Effect.succeed([]),
    onSome: ({ getProviders }) => getProviders,
  });
  const getSettings = serverSettings.getSettings.pipe(Effect.orDie);

  const resolve = Effect.fnUntraced(function* (
    commandId: CommandId,
    projectId: ProjectId,
    selection: ModelSelection,
    own?: Parameters<typeof resolveAccountSelection>[0]["own"],
  ) {
    const settings = yield* getSettings;
    const providers = yield* getProviders;
    const now = yield* Clock.currentTimeMillis;
    const resolved = resolveAccountSelection({
      settings,
      providers,
      projectId,
      now,
      selection,
      ...(own === undefined ? {} : { own }),
    });
    if ("selection" in resolved) return resolved.selection;
    // A repeated command only replays its receipt.
    if (yield* hasReceipt(commandId)) return withoutNamedAccount(selection);
    const { refused } = resolved;
    const name =
      providers.find(({ instanceId }) => instanceId === refused)?.displayName ??
      settings.providerInstances[refused]?.displayName ??
      refused;
    return yield* new ThreadManagementProviderInstanceDisabledError({
      projectId,
      instanceId: refused,
      reason: `The account "${name}" ${OBSTACLES[resolved.obstacle]}, or choose another account for this thread.`,
    });
  });

  /** `command` with the account that it runs on. */
  const resolveCommand = Effect.fn("AccountStarts.resolveCommand")(function* (
    command: OrchestrationV2ServerCommand,
  ): Effect.fn.Return<
    OrchestrationV2ServerCommand,
    | ThreadManagementProviderInstanceDisabledError
    | Effect.Error<ReturnType<typeof orchestrator.getThreadRecords>>
  > {
    switch (command.type) {
      case "thread.create":
      case "delegated_task.request":
      case "message.dispatch":
      case "runtime-request.respond":
      case "thread.model-selection.set":
      case "provider.switch":
      case "queued-run.edit":
        break;
      default:
        return command;
    }
    const asked = command.modelSelection;
    const settings = yield* getSettings;
    // Without a group there is nothing to resolve, and nothing to read.
    const isGrouped =
      asked === undefined
        ? settings.instanceRollover.groups.length > 0
        : accountGroupOf(settings, asked.instanceId) !== undefined;
    if (!isGrouped && (asked === undefined || namedAccount(asked) === undefined)) return command;

    if (command.type === "thread.create") {
      if (command.importedNativeThread !== undefined) return command;
      // An agent names an account, or passes on its own. A schedule stores one for its group.
      const isAgents =
        command.createdBy === "agent" && command.initialMessage?.scheduledTaskId === undefined;
      const own = { instanceId: command.modelSelection.instanceId, started: false };
      const modelSelection = yield* resolve(
        command.commandId,
        command.projectId,
        command.modelSelection,
        isAgents ? own : undefined,
      );
      return { ...command, modelSelection };
    }
    if (command.type === "delegated_task.request") {
      const { modelSelection: selection, commandId } = command;
      const { thread } = yield* readThread(command.parentThreadId);
      const own = { instanceId: selection.instanceId, started: false };
      const modelSelection = yield* resolve(commandId, thread.projectId, selection, own);
      return { ...command, modelSelection };
    }
    // The switch at a limit has chosen its account by the same rules.
    if (
      command.type === "message.dispatch" &&
      command.creationSource === "server" &&
      command.manualContinuationOfRunId !== undefined
    )
      return command;
    const target = yield* readThread(command.threadId);
    const own = ownAccount(target);
    // Only a message starts a thread. The others leave one without a turn as it is.
    if (asked === undefined && (own.started || command.type !== "message.dispatch")) return command;
    const modelSelection = yield* resolve(
      command.commandId,
      target.thread.projectId,
      asked ?? target.thread.modelSelection,
      own,
    );
    return { ...command, modelSelection };
  });

  /** `check` for a thread that does not exist yet, on the account that would take it. */
  const checkStart =
    <
      Input extends {
        readonly projectId: ProjectId;
        readonly commandId: CommandId;
        readonly instanceId: ProviderInstanceId;
        readonly model?: ModelSelection["model"] | undefined;
        readonly options?: ModelSelection["options"] | undefined;
      },
      A,
      F,
    >(
      check: (input: Input) => Effect.Effect<A, F>,
    ) =>
    (input: Input) => {
      const { instanceId, model, options } = input;
      if (model === undefined) return check(input);
      const selection = { instanceId, model, ...(options === undefined ? {} : { options }) };
      return Effect.flatMap(
        resolve(input.commandId, input.projectId, selection),
        ({ instanceId }) => check({ ...input, instanceId }),
      );
    };

  return { resolveCommand, checkStart };
});
