import { expect, it } from "@effect/vitest";
import { MessageId, ProjectId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { InstanceRolloverGroupId } from "@t3tools/contracts/forkInstanceRollover";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { OrchestrationV2ServerCommand } from "@t3tools/contracts/orchestrationV2";
import {
  defaultInstanceIdForDriver,
  ProviderDriverKind,
  ProviderInstanceId,
} from "@t3tools/contracts/providerInstance";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import * as Effect from "effect/Effect";

import {
  FIRST,
  instanceSnapshot,
  MODEL,
  SECOND,
  THIRD,
} from "../../../testkit/InstanceRolloverKit.ts";
import { makeThreadAccounts } from "./threadAccounts.ts";

const claude = ProviderDriverKind.make("claudeAgent");
const FOURTH = ProviderInstanceId.make("fourth");
const FOLDER = "/work";
const LOCAL = "local-model";
const group = (name: string, ...instanceIds: ReadonlyArray<ProviderInstanceId>) => ({
  id: InstanceRolloverGroupId.make(name),
  name,
  instanceIds,
});
/** "Home" holds the first two accounts, "Work" the others. Only the fourth knows the folder. */
const providers = [
  instanceSnapshot(FIRST),
  instanceSnapshot(SECOND),
  instanceSnapshot(THIRD, { models: [] }),
  instanceSnapshot(FOURTH, {
    workspaceSnapshots: [
      {
        cwd: FOLDER,
        models: [MODEL, LOCAL].map((slug) => ({
          slug,
          name: slug,
          isCustom: false,
          capabilities: null,
        })),
      },
    ] as never,
  }),
];
const on = (instanceId: ProviderInstanceId, model = MODEL): ModelSelection => ({
  instanceId,
  model,
});

interface ThreadState {
  readonly on: ProviderInstanceId;
  readonly turns?: number;
  readonly items?: number;
  readonly by?: "user" | "agent";
  /** The accounts of its queued messages, in their order. */
  readonly queued?: ReadonlyArray<ProviderInstanceId>;
}
const accountsWith = (thread: ThreadState) => {
  const queued = (thread.queued ?? []).map((instanceId, index) => ({
    id: `queued:${index}`,
    status: "queued",
    modelSelection: on(instanceId),
  }));
  const state = {
    projectId: ProjectId.make("project"),
    worktreePath: null,
    modelSelection: on(thread.on),
    latestRunId: thread.turns === undefined ? null : "run",
    itemCount: thread.items ?? 0,
    forkedFrom: null,
    activeProviderThreadId: null,
    createdBy: thread.by ?? "user",
  };
  return makeThreadAccounts({
    projections: {
      getThread: () => Effect.succeed(state),
      getThreadShell: () => Effect.succeed(state),
      getThreadRecords: (_: ThreadId, __: unknown, filter: { runIds: ReadonlyArray<string> }) =>
        Effect.succeed({
          thread: state,
          runs: queued.filter((run) => filter.runIds.includes(run.id)),
        }),
    } as never,
    projects: { get: () => Effect.succeedSome({ workspaceRoot: FOLDER }) } as never,
    getSettings: Effect.succeed({
      ...DEFAULT_SERVER_SETTINGS,
      providerInstances: Object.fromEntries(
        [FIRST, SECOND, THIRD, FOURTH].map((id) => [id, { driver: claude, enabled: true }]),
      ),
      instanceRollover: {
        enabled: false,
        groups: [group("Home", FIRST, SECOND), group("Work", THIRD, FOURTH)],
      },
    }),
    getProviders: Effect.succeed(providers),
    ask: () => Effect.void,
  });
};
const threadId = ThreadId.make("thread");
const message = (modelSelection?: ModelSelection) =>
  ({
    type: "message.dispatch",
    threadId,
    messageId: MessageId.make("message"),
    createdBy: "user",
    creationSource: "web",
    ...(modelSelection === undefined ? {} : { modelSelection }),
  }) as unknown as OrchestrationV2ServerCommand;
const change = (modelSelection: ModelSelection) =>
  ({
    type: "thread.model-selection.set",
    threadId,
    modelSelection,
  }) as OrchestrationV2ServerCommand;
const edit = (index: number, modelSelection: ModelSelection) =>
  ({
    type: "queued-run.edit",
    threadId,
    runId: RunId.make(`queued:${index}`),
    modelSelection,
  }) as unknown as OrchestrationV2ServerCommand;
const queueOn = (...queued: ReadonlyArray<ProviderInstanceId>) => ({
  on: SECOND,
  turns: 1,
  queued,
});

it.effect.each<
  readonly [string, ThreadState, OrchestrationV2ServerCommand, ProviderInstanceId | undefined]
>([
  ["an old client sends another instance", { on: SECOND, turns: 1 }, message(on(FIRST)), SECOND],
  ["another model of the same group", { on: SECOND, turns: 1 }, change(on(FIRST)), SECOND],
  ["another group", { on: SECOND, turns: 1 }, message(on(THIRD)), FOURTH],
  ["no selection on a started thread", { on: SECOND, turns: 1 }, message(), undefined],
  ["an edit of an earlier queued message", queueOn(FOURTH, FIRST), edit(0, on(THIRD)), FOURTH],
  ["an edit after a move of the thread", queueOn(FIRST), edit(0, on(SECOND)), FIRST],
  ["imported history without a turn", { on: SECOND, items: 3 }, message(on(FIRST)), SECOND],
  ["a thread without a turn", { on: SECOND }, message(), FIRST],
  ["an agent's empty thread", { on: SECOND, by: "agent" }, message(on(FIRST)), SECOND],
  ["a model of the folder", { on: SECOND, turns: 1 }, message(on(THIRD, LOCAL)), FOURTH],
  ["an unknown catalog goes after a known one", { on: THIRD }, message(on(THIRD)), FOURTH],
  [
    "without a group, an instance is itself",
    { on: SECOND, turns: 1 },
    message(on(defaultInstanceIdForDriver(ProviderDriverKind.make("codex")))),
    ProviderInstanceId.make("codex"),
  ],
])("%s", ([, thread, command, expected]) =>
  Effect.gen(function* () {
    const resolved = yield* accountsWith(thread).resolveCommand(command);
    const selection = "modelSelection" in resolved ? resolved.modelSelection : undefined;
    expect(selection?.instanceId).toBe(expected);
  }),
);

it.effect("delivers a queued message on the account that the thread has then", () =>
  Effect.gen(function* () {
    const { atDelivery } = accountsWith({ on: SECOND });
    const thread = { projectId: ProjectId.make("project"), worktreePath: null };
    const moved = { ...thread, modelSelection: on(SECOND) };
    expect((yield* atDelivery(moved, on(FIRST))).instanceId).toBe(SECOND);
    // One for another group finds its account at that moment too.
    expect((yield* atDelivery(moved, on(THIRD))).instanceId).toBe(FOURTH);
  }),
);
