/** Fork: the life of a watch that a subagent holds. See `docs/user/subagents.md`. */
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { CommandId, EventId, NodeId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2DomainEvent } from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { PullRequestDetail } from "@t3tools/contracts/pullRequest";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as ProviderReplayHarness from "../../testkit/ProviderReplayHarness.ts";
import { makeEndSubagentWatches } from "../fork/endSubagentWatches.ts";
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
    const now = yield* DateTime.now;
    yield* apply(
      {
        type: "subagent.updated",
        threadId: parentThreadId,
        occurredAt: now,
        payload: {
          id: NodeId.make(`task:${name}`),
          threadId: parentThreadId,
          runId: null,
          parentNodeId: NodeId.make(`node:${parentThreadId}`),
          origin: "app_owned",
          createdBy: "agent",
          driver: adapter.driver,
          providerInstanceId: instanceId,
          providerThreadId: null,
          childThreadId: id,
          nativeTaskRef: null,
          prompt: name,
          title: name,
          model: null,
          status: "completed",
          result: "Done",
          startedAt: now,
          completedAt: now,
          updatedAt: now,
        },
      },
      `task:${name}`,
    );
    return id;
  });

const watch = (threadId: ThreadId, linkUrl = url) =>
  Effect.flatMap(Orchestrator.OrchestratorV2, (orchestrator) =>
    orchestrator.dispatch({
      type: "thread.pull-request.watch",
      commandId: CommandId.make(`watch:${threadId}`),
      threadId,
      ...key,
      watching: true,
      link: { url: linkUrl, source: "agent" },
    }),
  );

/** A person turns the watch on in the app. */
const watchByPerson = (threadId: ThreadId) =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    yield* orchestrator.dispatch({
      type: "thread.pull-request.link",
      commandId: CommandId.make(`link:${threadId}`),
      threadId,
      ...key,
      url,
      source: "manual",
    });
    yield* orchestrator.dispatch({
      type: "thread.pull-request.watch",
      commandId: CommandId.make(`watch-by-person:${threadId}`),
      threadId,
      ...key,
      watching: true,
    });
  });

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
  "%s of a lead ends the watches below it, and nobody can start one there",
  (type) =>
    Effect.gen(function* () {
      const lead = yield* createLead;
      const child = yield* createSubagent(lead, "child");
      const nested = yield* createSubagent(child, "nested");
      yield* watch(nested);
      yield* TestClock.adjust("1 minute");
      yield* putAway(type, lead);
      const reactor = yield* boot({ detail: {} });
      yield* reactor.sweep;
      assert.deepEqual(yield* stateOf(nested), { watching: false, wakes: 0 });

      yield* TestClock.adjust("1 minute");
      assert.equal((yield* Effect.exit(watch(child)))._tag, "Failure");
      assert.equal((yield* Effect.exit(watchByPerson(child)))._tag, "Failure");
      assert.isFalse((yield* stateOf(child)).watching);
    }).pipe(Effect.provide(layerTest)),
);

it.effect("a lead that came back before the next sweep hears its subagent as before", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const lead = yield* createLead;
    const child = yield* createSubagent(lead, "child");
    yield* watch(child);
    const host = { detail: {} };
    const reactor = yield* boot(host);
    yield* reactor.sweep;
    yield* TestClock.adjust("1 second");
    yield* putAway("thread.archive", lead);
    yield* orchestrator.dispatch({
      type: "thread.unarchive",
      commandId: CommandId.make("unarchive:lead"),
      threadId: lead,
    });
    host.detail = failing;
    yield* reactor.sweep;
    assert.deepEqual(yield* stateOf(child), { watching: true, wakes: 1 });
  }).pipe(Effect.provide(layerTest)),
);

it.effect("a lead takes over at once from a watch that nobody hears any more", () =>
  Effect.gen(function* () {
    const lead = yield* createLead;
    const child = yield* createSubagent(lead, "child");
    const nested = yield* createSubagent(child, "nested");
    yield* watch(nested);
    yield* TestClock.adjust("1 second");
    assert.equal((yield* Effect.exit(watch(lead)))._tag, "Failure");
    yield* putAway("thread.settle", child);
    yield* watchByPerson(lead);
    assert.isTrue((yield* stateOf(lead)).watching);
    const reactor = yield* boot({ detail: {} });
    yield* reactor.sweep;
    assert.isTrue((yield* stateOf(lead)).watching);
    assert.isFalse((yield* stateOf(nested)).watching);
  }).pipe(Effect.provide(layerTest)),
);

it.effect.each([
  ["the same address", url],
  ["the address from after a rename", "https://github.com/acme/renamed/pull/7"],
] as const)("after a takeover with %s only the newer watch stays", ([, newUrl]) =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const lead = yield* createLead;
    const child = yield* createSubagent(lead, "child");
    const nested = yield* createSubagent(child, "nested");
    yield* watch(nested);
    yield* TestClock.adjust("1 second");
    yield* putAway("thread.settle", child);
    yield* watch(lead, newUrl);
    // The settled lead comes back before the sweep.
    yield* orchestrator.dispatch({
      type: "thread.unsettle",
      reason: "user",
      commandId: CommandId.make("unsettle:child"),
      threadId: child,
    });
    const host = { detail: {} };
    const reactor = yield* boot(host);
    yield* reactor.sweep;
    assert.deepEqual(yield* stateOf(nested), { watching: false, wakes: 0 });
    host.detail = failing;
    yield* reactor.sweep;
    assert.deepEqual(yield* stateOf(nested), { watching: false, wakes: 0 });
    assert.deepEqual(yield* stateOf(lead), { watching: true, wakes: 1 });
  }).pipe(Effect.provide(layerTest)),
);

it.effect("a watch that starts after a settle check stops the settling of its lead", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const lead = yield* createLead;
    const child = yield* createSubagent(lead, "child");
    const { thread } = yield* orchestrator.getThreadRecords(lead, []);
    yield* watch(child);
    const settle = (nth: number) =>
      orchestrator
        .dispatch({
          type: "thread.auto-settle",
          commandId: CommandId.make(`auto-settle:${nth}`),
          threadId: lead,
          snapshotAt: thread.updatedAt,
        })
        .pipe(Effect.exit);
    assert.equal((yield* settle(1))._tag, "Failure");
    yield* orchestrator.dispatch({
      type: "thread.pull-request.watch",
      commandId: CommandId.make("unwatch:child"),
      threadId: child,
      ...key,
      watching: false,
    });
    assert.equal((yield* settle(2))._tag, "Success");
  }).pipe(Effect.provide(layerTest)),
);

it.effect(
  "a watch that someone just stopped does not keep the other layers of a merge watched",
  () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const lead = yield* createLead;
      const [first, second] = [
        yield* createSubagent(lead, "first"),
        yield* createSubagent(lead, "second"),
      ];
      yield* watch(first);
      const other = { ...key, number: 8 };
      yield* orchestrator.dispatch({
        type: "thread.pull-request.watch",
        commandId: CommandId.make("watch:second"),
        threadId: second,
        ...other,
        watching: true,
        link: { url: "https://github.com/acme/app/pull/8", source: "agent" },
      });
      const end = yield* makeEndSubagentWatches.pipe(
        Effect.provideService(Orchestrator.OrchestratorV2, {
          ...orchestrator,
          dispatch: (command) =>
            (command.type === "thread.pull-request-watch.sync" && command.threadId === first
              ? orchestrator.dispatch({
                  type: "thread.pull-request.watch",
                  commandId: CommandId.make("unwatch:first"),
                  threadId: first,
                  ...key,
                  watching: false,
                })
              : Effect.void
            ).pipe(Effect.andThen(orchestrator.dispatch(command))),
        }),
        Effect.provide(NodeCrypto.layer),
      );
      yield* end(lead, key, [{ number: 7 }, { number: 8 }], "merged");
      assert.isFalse((yield* stateOf(first)).watching);
      assert.isFalse((yield* stateOf(second)).watching);
    }).pipe(Effect.provide(layerTest)),
);
