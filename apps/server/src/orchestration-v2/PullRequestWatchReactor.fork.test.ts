/** Fork: the life of a watch that a subagent holds. See `docs/user/subagents.md`. */
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  CommandId,
  EventId,
  MessageId,
  ProjectId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2DomainEvent } from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { PullRequestDetail } from "@t3tools/contracts/pullRequest";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as ProviderReplayHarness from "../../testkit/ProviderReplayHarness.ts";
import { withoutWatchedLeads } from "../fork/subagentPullRequestWatch.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ServerSettings from "../serverSettings.ts";
import { CodexProviderCapabilities } from "./Adapters/CodexAdapterSupport.ts";
import * as AgentPullRequestEnds from "./AgentPullRequestEnds.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as PullRequestWatchReactor from "./PullRequestWatchReactor.ts";

const instanceId = ProviderInstanceId.make("codex");
const projectId = ProjectId.make("project:subagent-watch");
const adapter = {
  instanceId,
  driver: ProviderDriverKind.make("codex"),
  getCapabilities: () => Effect.succeed(CodexProviderCapabilities),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" as const }),
  openSession: () => Effect.die("Runs here never reach a provider"),
} as ProviderAdapter.ProviderAdapter["Service"];
const layerDatabase = SqlitePersistence.layerMemory;
const layerTest = Layer.mergeAll(
  ProviderReplayHarness.layerWithRegistry(
    { name: "subagent-watch" },
    ProviderAdapterRegistry.layerFromAdapters([adapter]),
    { databaseLayer: layerDatabase, runEffectWorker: false },
  ),
  ProjectionStore.layer.pipe(Layer.provide(NodeCrypto.layerDigest), Layer.provide(layerDatabase)),
  ServerSettings.layerTest(),
);

const key = { host: "github.com", repository: "acme/app", number: 7 };
const url = "https://github.com/acme/app/pull/7";

const apply = (event: Omit<OrchestrationV2DomainEvent, "id">, id: string) =>
  Effect.flatMap(ProjectionStore.ProjectionStoreV2, (projections) =>
    projections.apply({ ...event, id: EventId.make(id) } as OrchestrationV2DomainEvent),
  );

const createLead = Effect.gen(function* () {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const threadId = ThreadId.make("lead");
  yield* orchestrator.dispatch({
    type: "thread.create",
    commandId: CommandId.make("create:lead"),
    threadId,
    projectId,
    title: "Lead",
    modelSelection: { instanceId, model: "gpt-5.1-codex" },
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    createdBy: "user",
    creationSource: "web",
  });
  return threadId;
});

const createSubagent = (parentThreadId: ThreadId, name: string) =>
  Effect.gen(function* () {
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const parent = yield* projections.getThread(parentThreadId);
    const id = ThreadId.make(name);
    yield* apply(
      {
        type: "thread.created",
        threadId: id,
        occurredAt: yield* DateTime.now,
        payload: {
          ...parent,
          id,
          title: name,
          lineage: { ...parent.lineage, parentThreadId, relationshipToParent: "subagent" },
        },
      },
      `created:${name}`,
    );
    return id;
  });

const watch = (threadId: ThreadId) =>
  Effect.flatMap(Orchestrator.OrchestratorV2, (orchestrator) =>
    orchestrator.dispatch({
      type: "thread.pull-request.watch",
      commandId: CommandId.make(`watch:${threadId}`),
      threadId,
      ...key,
      watching: true,
      link: { url, source: "agent" },
    }),
  );

const stateOf = (threadId: ThreadId) =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const { thread, messages } = yield* orchestrator.getThreadRecords(threadId, ["messages"]);
    return {
      watching: thread.pullRequests?.some((link) => link.watch !== undefined) === true,
      wakes: messages.length,
    };
  });

/** A server process: its memory starts empty, the database stays. */
const boot = (host: { detail: Partial<PullRequestDetail> }) =>
  PullRequestWatchReactor.makeFromSource.pipe(
    Effect.provide(
      Layer.mergeAll(
        NodeServices.layer,
        NodeCrypto.layer,
        Layer.fresh(AgentPullRequestEnds.layer),
        Layer.succeed(PullRequestWatchReactor.PullRequestWatchSource, {
          detail: () =>
            Effect.succeed({
              provider: "github",
              capabilities: { checksAlwaysReport: true },
              number: key.number,
              state: "open",
              isDraft: false,
              mergeability: "mergeable",
              headSha: "abc1234def",
              baseBranch: "main",
              mergedAt: null,
              closedAt: null,
              checks: [{ name: "lint", status: "pending", description: null, url: null }],
              ...host.detail,
            } as unknown as PullRequestDetail),
          activity: () =>
            Effect.succeed({
              comments: [],
              commentCount: 0,
              commentsTruncated: false,
              reviewThreads: [],
              commits: [],
            }),
          threadComments: () => Effect.succeed({ comments: [], nextCursor: null, hasMore: false }),
          checks: () => Effect.die("unused"),
          pollsChecks: () => false,
          watchFingerprint: () => Effect.succeed(null),
          invalidate: () => Effect.void,
          changes: () => Effect.succeed(Stream.never),
          withSharedProjectReads: (effect) => effect,
        }),
      ),
    ),
  );

const failing: Partial<PullRequestDetail> = {
  checks: [{ name: "lint", status: "failure", description: null, url: null }],
};

const putAway = (type: "thread.archive" | "thread.settle", threadId: ThreadId) =>
  Effect.flatMap(Orchestrator.OrchestratorV2, (orchestrator) =>
    orchestrator.dispatch({ type, commandId: CommandId.make(`${type}:${threadId}`), threadId }),
  );

it.effect.each(["thread.archive", "thread.settle"] as const)(
  "%s of a lead ends the watches below it, and none that starts later",
  (type) =>
    Effect.gen(function* () {
      const lead = yield* createLead;
      const child = yield* createSubagent(lead, "child");
      const nested = yield* createSubagent(child, "nested");
      yield* watch(nested);
      yield* TestClock.adjust("1 minute");
      yield* putAway(type, lead);
      const host = { detail: {} };
      const reactor = yield* boot(host);
      yield* reactor.sweep;
      assert.deepEqual(yield* stateOf(nested), { watching: false, wakes: 0 });

      // A person went on with the subagent itself.
      yield* TestClock.adjust("1 minute");
      yield* watch(child);
      yield* reactor.sweep;
      host.detail = failing;
      yield* reactor.sweep;
      assert.deepEqual(yield* stateOf(child), { watching: true, wakes: 1 });
    }).pipe(Effect.provide(layerTest)),
);

it.effect("a running server ends the watch as soon as the lead is archived", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const lead = yield* createLead;
    const child = yield* createSubagent(lead, "child");
    yield* watch(child);
    const reactor = yield* boot({ detail: {} });
    yield* reactor.start();
    yield* reactor.sweep;
    yield* TestClock.adjust("1 second");
    const ended = yield* orchestrator.streamDomainEvents.pipe(
      Stream.filter(
        (event) =>
          event.threadId === child &&
          (event.type === "thread.pull-request-synced" ||
            event.type === "thread.pull-request-link-updated"),
      ),
      Stream.take(1),
      Stream.runDrain,
      Effect.forkChild({ startImmediately: true }),
    );
    yield* putAway("thread.archive", lead);
    yield* Fiber.join(ended);
    assert.deepEqual(yield* stateOf(child), { watching: false, wakes: 0 });
  }).pipe(Effect.scoped, Effect.provide(layerTest)),
);

it.effect("a lead settles by itself only after the watches below it ended", () =>
  Effect.gen(function* () {
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const lead = yield* createLead;
    const child = yield* createSubagent(lead, "child");
    const nested = yield* createSubagent(child, "nested");
    const settleable = withoutWatchedLeads(projections)([{ id: lead }, { id: child }]);
    assert.lengthOf(yield* settleable, 2);
    yield* watch(nested);
    assert.lengthOf(yield* settleable, 0);
  }).pipe(Effect.provide(layerTest)),
);

/** The lead ran `gh pr merge 7`, and the server stopped before it read the pull request again. */
const mergeByLead = (lead: ThreadId) =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    yield* orchestrator.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make("send:lead"),
      threadId: lead,
      messageId: MessageId.make("message:lead"),
      text: "Merge it",
      attachments: [],
      createdBy: "user",
      creationSource: "web",
      dispatchMode: { type: "start_immediately" },
    });
    const run = (yield* orchestrator.getThreadProjection(lead)).runs[0]!;
    const now = yield* DateTime.now;
    yield* apply(
      {
        type: "turn-item.updated",
        threadId: lead,
        occurredAt: now,
        payload: {
          id: TurnItemId.make("item:merge"),
          threadId: lead,
          runId: run.id,
          nodeId: run.rootNodeId,
          providerThreadId: null,
          providerTurnId: null,
          nativeItemRef: null,
          parentItemId: null,
          ordinal: 100,
          status: "completed",
          title: null,
          startedAt: now,
          completedAt: now,
          updatedAt: now,
          type: "command_execution",
          input: `gh pr merge ${key.number} --squash`,
          output: "",
          exitCode: 0,
        },
      },
      "merge",
    );
    return now;
  });

it.effect.each([
  ["by its lead just before a restart ends the watch without a wake", 0, 0],
  ["by someone else after the command of its lead wakes the subagent", 60, 1],
] as const)("a merge %s", ([, minutesLater, wakes]) =>
  Effect.gen(function* () {
    const lead = yield* createLead;
    const child = yield* createSubagent(lead, "child");
    yield* watch(child);
    yield* TestClock.adjust("1 minute");
    const commandAt = yield* mergeByLead(lead);
    yield* TestClock.adjust("2 hours");
    const reactor = yield* boot({
      detail: {
        state: "merged",
        mergedAt: DateTime.formatIso(DateTime.add(commandAt, { minutes: minutesLater })),
      },
    });
    yield* reactor.sweep;
    assert.deepEqual(yield* stateOf(child), { watching: false, wakes });
  }).pipe(Effect.provide(layerTest)),
);
