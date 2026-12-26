/**
 * Fork: the account that a command runs on. Every command that starts a thread or a turn passes
 * `ThreadManagementService.dispatch`, so clients, schedules and agents get the same answer there.
 */
import type { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type {
  OrchestrationV2ServerCommand,
  OrchestrationV2ThreadProjection,
} from "@t3tools/contracts/orchestrationV2";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import {
  accountStart,
  accountGroupOf,
  resolveAccountSelection,
} from "@t3tools/shared/forkAccounts";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import * as ProviderRegistry from "../../provider/ProviderRegistry.ts";
import type * as ServerSettings from "../../serverSettings.ts";

type Projection = Pick<OrchestrationV2ThreadProjection, "thread" | "runs">;

/** A fork and an imported thread go on with a conversation that one account holds. */
const hasStarted = ({ thread, runs }: Projection) =>
  runs.length > 0 || thread.forkedFrom !== null || thread.activeProviderThreadId !== null;

export const makeAccountStarts = Effect.fnUntraced(function* <E>(
  serverSettings: ServerSettings.ServerSettingsService["Service"],
  readRecords: (
    threadId: ThreadId,
    fields: ["runs"],
    filter: { readonly latestRunLimit: 1 },
  ) => Effect.Effect<Projection, E>,
) {
  const readThread = (threadId: ThreadId) => readRecords(threadId, ["runs"], { latestRunLimit: 1 });
  // Test servers without providers run without it.
  const registry = yield* Effect.serviceOption(ProviderRegistry.ProviderRegistry);
  const read = Effect.all({
    settings: serverSettings.getSettings.pipe(Effect.orDie),
    providers: Option.match(registry, {
      onNone: () => Effect.succeed([]),
      onSome: ({ getProviders }) => getProviders,
    }),
    now: Clock.currentTimeMillis,
  });
  const resolve = (
    selection: ModelSelection,
    projectId: ProjectId,
    thread: "new" | "prefer" | "started",
  ) =>
    Effect.map(read, (state) =>
      resolveAccountSelection({ ...state, selection, projectId, thread }),
    );

  /** `command` with the account that it runs on. */
  const resolveCommand = Effect.fn("AccountStarts.resolveCommand")(function* (
    command: OrchestrationV2ServerCommand,
  ): Effect.fn.Return<OrchestrationV2ServerCommand, E> {
    switch (command.type) {
      case "thread.create": {
        // Without a first message the choice stays open, and the option "Account" with it.
        if (command.initialMessage === undefined || command.importedNativeThread !== undefined)
          return command;
        // An agent names an account or passes on its own, so that one goes first. A schedule
        // stores a choice, which means the group.
        const thread =
          command.createdBy === "agent" && command.initialMessage.scheduledTaskId === undefined
            ? "prefer"
            : "new";
        const modelSelection = yield* resolve(command.modelSelection, command.projectId, thread);
        return { ...command, modelSelection };
      }
      case "delegated_task.request": {
        const { thread } = yield* readThread(command.parentThreadId);
        const modelSelection = yield* resolve(command.modelSelection, thread.projectId, "prefer");
        return { ...command, modelSelection };
      }
      case "message.dispatch": {
        const target = yield* readThread(command.threadId);
        const started = hasStarted(target);
        if (started && command.modelSelection === undefined) return command;
        const asked = command.modelSelection ?? target.thread.modelSelection;
        const resolved = yield* resolve(
          asked,
          target.thread.projectId,
          started ? "started" : "new",
        );
        return resolved === asked ? command : { ...command, modelSelection: resolved };
      }
      case "thread.model-selection.set":
      case "provider.switch":
      case "queued-run.edit": {
        if (command.modelSelection === undefined) return command;
        const target = yield* readThread(command.threadId);
        if (!hasStarted(target)) return command;
        const { projectId } = target.thread;
        const modelSelection = yield* resolve(command.modelSelection, projectId, "started");
        return { ...command, modelSelection };
      }
      default:
        return command;
    }
  });

  /** `check` for a thread that does not exist yet, on the account that would take it. */
  const checkStart =
    <
      Input extends { readonly projectId: ProjectId; readonly instanceId: ProviderInstanceId },
      A,
      E,
    >(
      check: (input: Input) => Effect.Effect<A, E>,
    ) =>
    (input: Input) =>
      Effect.flatMap(read, (state) => {
        const { projectId, instanceId: selected } = input;
        const group = accountGroupOf(state.settings, selected);
        if (group === undefined) return check(input);
        const { instanceId } = accountStart({ ...state, projectId, group, selected, model: null });
        return check({ ...input, instanceId });
      });

  return { resolveCommand, checkStart };
});
