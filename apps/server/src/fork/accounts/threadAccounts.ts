/**
 * Fork: the account of a thread. The Orchestrator asks it under the lock of the thread: for each
 * command, and again when a queued message is delivered. The rule itself is `accountFor`.
 */
import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type {
  OrchestrationV2AppThread,
  OrchestrationV2ServerCommand,
} from "@t3tools/contracts/orchestrationV2";
import type { ServerProvider } from "@t3tools/contracts/server";
import type { ServerSettings } from "@t3tools/contracts/settings";
import {
  type AccountFit,
  accountFits,
  accountFor,
  accountGroupOf,
  type OwnAccount,
} from "@t3tools/shared/forkAccounts";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import { OrchestratorDispatchError } from "../../orchestration-v2/Orchestrator.ts";
import type * as ProjectionStore from "../../orchestration-v2/ProjectionStore.ts";
import type * as ProjectStore from "../../orchestration-v2/ProjectStore.ts";

const OBSTACLES: Readonly<Record<NonNullable<AccountFit["obstacle"]>, string>> = {
  off: "is off. Turn it on in Settings > Providers.",
  "off-in-project": "is off in this project. Turn it on in the settings of the project.",
  "signed-out": "is signed out. Sign in to it in Settings > Accounts.",
  missing: "is not ready. Settings > Providers says why.",
  model: "does not offer the model of this thread.",
  options: "does not offer the model options of this thread.",
};

type Place = Pick<OrchestrationV2AppThread, "projectId" | "worktreePath">;
type Thread = Place & Pick<OrchestrationV2AppThread, "modelSelection">;

/** Before the lock, a thread with a conversation at its provider surely started. */
export const ownAccount = (
  thread: Pick<OrchestrationV2AppThread, "modelSelection" | "activeProviderThreadId">,
): OwnAccount => ({
  instanceId: thread.modelSelection.instanceId,
  started: thread.activeProviderThreadId !== null,
});

export const makeThreadAccounts = (services: {
  readonly projections: ProjectionStore.ProjectionStoreV2["Service"];
  readonly projects: ProjectStore.ProjectStoreV2["Service"];
  readonly getSettings: Effect.Effect<ServerSettings | undefined>;
  readonly getProviders: Effect.Effect<ReadonlyArray<ServerProvider>>;
  /** Asks an account for its models. The answer comes later, as a changed snapshot. */
  readonly ask: (
    instanceId: ModelSelection["instanceId"],
    cwd: string | null,
  ) => Effect.Effect<void>;
}) => {
  const { projections, projects, getProviders } = services;

  /** The folder that a thread works in, whose own models count. */
  const folderOf = ({ projectId, worktreePath }: Place) =>
    worktreePath !== null
      ? Effect.succeed(worktreePath)
      : projects.get(projectId).pipe(
          Effect.map(Option.match({ onNone: () => null, onSome: (row) => row.workspaceRoot })),
          Effect.orElseSucceed(() => null),
        );
  const inputFor = Effect.fnUntraced(function* (
    settings: ServerSettings,
    place: Place,
    selection: ModelSelection,
  ) {
    const providers = yield* getProviders;
    const now = yield* Clock.currentTimeMillis;
    const cwd = yield* folderOf(place);
    return { settings, providers, projectId: place.projectId as ProjectId, cwd, selection, now };
  });

  /** `selection` on the account where `place` runs it. Without a group, nothing more is read. */
  const accountIn = Effect.fnUntraced(function* (
    settings: ServerSettings,
    place: Place,
    selection: ModelSelection,
    own?: OwnAccount,
  ) {
    if (accountGroupOf(settings, selection.instanceId) === undefined) return selection;
    return accountFor(yield* inputFor(settings, place, selection), own);
  });

  /** What the accounts of a group can do for a thread as it stands, for the switch at a limit. */
  const fitsOf = (
    settings: ServerSettings,
    thread: Thread,
    instanceIds: ReadonlyArray<ModelSelection["instanceId"]>,
  ) =>
    Effect.map(inputFor(settings, thread, thread.modelSelection), (input) =>
      accountFits(input, instanceIds),
    );

  /** A queued message, at the moment that it leaves the queue. */
  const atDelivery = Effect.fnUntraced(function* (thread: Thread, selection: ModelSelection) {
    const settings = yield* services.getSettings;
    if (settings === undefined) return selection;
    const own = { instanceId: thread.modelSelection.instanceId, started: true };
    return yield* accountIn(settings, thread, selection, own);
  });

  /** Refuses a move to an account that cannot take the thread, with the reason. */
  const checkMove = Effect.fnUntraced(function* (
    settings: ServerSettings,
    command: Extract<OrchestrationV2ServerCommand, { readonly type: "provider.switch" }>,
  ) {
    const { instanceId } = command.modelSelection;
    const group = accountGroupOf(settings, instanceId);
    if (group === undefined) return;
    const thread = yield* projections.getThread(command.threadId);
    const input = yield* inputFor(settings, thread, command.modelSelection);
    const fit = accountFits(input, group.instanceIds).find(
      (candidate) => candidate.instanceId === instanceId,
    )!;
    const isAsking = fit.isUnknown && fit.state.kind !== "unknown-sign-in";
    if (fit.obstacle === undefined && !isAsking) return;
    if (isAsking) yield* services.ask(instanceId, input.cwd);
    const name =
      input.providers.find((provider) => provider.instanceId === instanceId)?.displayName ??
      settings.providerInstances[instanceId]?.displayName ??
      instanceId;
    const reason =
      fit.obstacle === undefined
        ? "is still checking what it offers. Try again in a moment."
        : OBSTACLES[fit.obstacle];
    return yield* new OrchestratorDispatchError({
      commandId: command.commandId,
      commandType: command.type,
      cause: `The account "${name}" ${reason}`,
    });
  });

  const resolve = Effect.fnUntraced(function* (command: OrchestrationV2ServerCommand) {
    const settings = yield* services.getSettings;
    if (!settings?.instanceRollover.groups.length) return command;
    switch (command.type) {
      case "thread.create": {
        const { modelSelection: asked, createdBy, initialMessage } = command;
        // Without a first message the choice stays open. An import goes on where it was.
        if (initialMessage === undefined || command.importedNativeThread !== undefined)
          return command;
        // An agent names an account, or passes on its own. A schedule stores one for its group.
        const isAgents = createdBy === "agent" && initialMessage.scheduledTaskId === undefined;
        const own = isAgents ? { instanceId: asked.instanceId, started: false } : undefined;
        return { ...command, modelSelection: yield* accountIn(settings, command, asked, own) };
      }
      case "delegated_task.request": {
        const { modelSelection: asked, parentThreadId } = command;
        const parent = yield* projections.getThread(parentThreadId);
        const own = { instanceId: asked.instanceId, started: false };
        return { ...command, modelSelection: yield* accountIn(settings, parent, asked, own) };
      }
      case "provider.switch":
        yield* checkMove(settings, command);
        return command;
      case "queued-run.edit": {
        const { modelSelection: asked, threadId, runId } = command;
        if (asked === undefined) return command;
        const { thread, runs } = yield* projections.getThreadRecords(threadId, ["runs"], {
          runIds: [runId],
        });
        const { instanceId } = runs[0]?.modelSelection ?? thread.modelSelection;
        const own = { instanceId, started: true };
        return { ...command, modelSelection: yield* accountIn(settings, thread, asked, own) };
      }
      case "message.dispatch":
      case "runtime-request.respond":
      case "thread.model-selection.set": {
        const isMessage = command.type === "message.dispatch";
        // The switch at a limit has chosen its account by the same fits.
        const isSwitch =
          isMessage &&
          command.creationSource === "server" &&
          command.manualContinuationOfRunId !== undefined;
        if (isSwitch || (command.modelSelection === undefined && !isMessage)) return command;
        const thread = yield* projections.getThreadShell(command.threadId);
        if (thread === null) return command;
        const own = {
          instanceId: thread.modelSelection.instanceId,
          // Imported history has items before it has a run.
          started:
            thread.latestRunId !== null ||
            thread.itemCount > 0 ||
            thread.forkedFrom !== null ||
            thread.activeProviderThreadId !== null,
        };
        // Only a message starts a thread, so the choice of an empty one stays open until then.
        if (own.started ? command.modelSelection === undefined : !isMessage) return command;
        const asked = command.modelSelection ?? thread.modelSelection;
        const stays = own.started || thread.createdBy === "agent" ? own : undefined;
        const modelSelection = yield* accountIn(settings, thread, asked, stays);
        return modelSelection === command.modelSelection ? command : { ...command, modelSelection };
      }
      default:
        return command;
    }
  });

  /** `command` with the account that it runs on. */
  const resolveCommand = <Command extends OrchestrationV2ServerCommand>(command: Command) =>
    resolve(command).pipe(
      Effect.map((resolved) => resolved as Command),
      Effect.mapError((cause) =>
        cause._tag === "OrchestratorDispatchError"
          ? cause
          : new OrchestratorDispatchError({
              commandId: command.commandId,
              commandType: command.type,
              cause,
            }),
      ),
      Effect.withSpan("ThreadAccounts.resolveCommand"),
    );

  return { resolveCommand, atDelivery, fitsOf };
};
