import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  CommandId,
  EventId,
  IssueOperationError,
  IssueTrackerKind,
  MessageId,
  type ModelSelection,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
} from "@t3tools/contracts";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ProviderReplayHarness from "../../testkit/ProviderReplayHarness.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import { CodexProviderCapabilities } from "./Adapters/CodexAdapterSupport.ts";
import * as EffectWorker from "./EffectWorker.ts";
import * as IssueWatchReactor from "./IssueWatchReactor.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectStore from "./ProjectStore.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import { pullRequestWakeMessagePrefix } from "./pullRequestWatch.ts";

const driver = ProviderDriverKind.make("codex");
const modelSelection = {
  instanceId: ProviderInstanceId.make("codex"),
  model: "gpt-5.4",
} satisfies ModelSelection;
const layerDatabase = SqlitePersistence.layerMemory;
const layerTest = Layer.merge(
  ProviderReplayHarness.layerWithRegistry(
    { name: "runtime-layer-fork" },
    ProviderAdapterRegistry.layerFromAdapters([
      {
        instanceId: modelSelection.instanceId,
        driver,
        getCapabilities: () => Effect.succeed(CodexProviderCapabilities),
        planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
        openSession: () => Effect.die("sessions are not used by these tests"),
      } as ProviderAdapter.ProviderAdapter["Service"],
    ]),
    {
      databaseLayer: layerDatabase,
      runEffectWorker: false,
      settings: { providerInstances: { [modelSelection.instanceId]: { driver, enabled: true } } },
    },
  ),
  ProjectStore.layer.pipe(Layer.provide(layerDatabase)),
).pipe(Layer.provide(NodeCrypto.layer));

const seedProject = (input: {
  readonly projectId: ProjectId;
  readonly title: string;
  readonly workspaceRoot: string;
  readonly defaultModelSelection: ModelSelection | null;
  readonly createdAt: string;
}) =>
  Effect.flatMap(ProjectStore.ProjectStoreV2, (projects) =>
    projects.apply({
      sequence: 0,
      eventId: EventId.make(`seed:${input.projectId}`),
      aggregateKind: "project",
      aggregateId: input.projectId,
      occurredAt: input.createdAt,
      commandId: null,
      causationEventId: null,
      correlationId: null,
      metadata: {},
      type: "project.created",
      payload: { ...input, scripts: [], updatedAt: input.createdAt },
    }),
  );

it.layer(layerTest)("OrchestrationV2LayerLive lifecycle", (it) => {
  // regression: queued wakes ran after unwatch and merge, and every sweep queued one more
  it.effect.each(["unwatch", "unlink", "merged"] as const)(
    "a busy thread holds one queued wake per pull request, and the watch end drops it: %s",
    (end) =>
      Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const threadId = ThreadId.make(`pr-watch-queued-${end}`);
        const projectId = ProjectId.make(`pr-watch-queued-project-${end}`);
        yield* seedProject({
          projectId,
          title: "Busy lead",
          workspaceRoot: `/workspace/pr-watch-queued-${end}`,
          defaultModelSelection: null,
          createdAt: "2026-10-01T00:00:00.000Z",
        });
        yield* orchestrator.dispatch({
          type: "thread.create",
          createdBy: "user",
          creationSource: "web",
          commandId: CommandId.make(`pr-watch-queued-create-${end}`),
          threadId,
          projectId,
          title: "Busy lead",
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: null,
        });
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          createdBy: "user",
          creationSource: "web",
          commandId: CommandId.make(`pr-watch-queued-busy-${end}`),
          threadId,
          messageId: MessageId.make(`pr-watch-queued-busy-${end}`),
          text: "Work for a long time.",
          attachments: [],
          dispatchMode: { type: "start_immediately" },
        });
        const key = { host: "github.com", repository: "pingdotgg/t3code", number: 7 };
        yield* orchestrator.dispatch({
          type: "thread.pull-request.watch",
          commandId: CommandId.make(`pr-watch-queued-start-${end}`),
          threadId,
          ...key,
          watching: true,
          link: { url: "https://github.com/pingdotgg/t3code/pull/7", source: "agent" },
        });
        const started = (yield* orchestrator.getThreadShell(threadId))?.pullRequests?.[0]?.watch;
        assert.isDefined(started);
        if (started === undefined) return;
        const sync = (name: string, watch: typeof started | null) =>
          orchestrator.dispatch({
            type: "thread.pull-request-watch.sync",
            commandId: CommandId.make(`pr-watch-queued-${name}-${end}`),
            threadId,
            ...key,
            startedAt: started.startedAt,
            watch,
            wake: {
              messageId: MessageId.make(`${pullRequestWakeMessagePrefix(key)}${name}-${end}`),
              text: `Update ${name}`,
              notification: { source: { kind: "monitor" }, outcome: "updated", summary: "#7" },
            },
          });
        const first = { ...started, headSha: "old", failedChecks: ["lint"] };
        yield* sync("first", first);
        const held = yield* sync("second", { ...first, conflicting: true }).pipe(Effect.flip);
        assert.equal(held._tag, "OrchestratorPullRequestWakeHeldError");
        assert.deepEqual(
          (yield* orchestrator.getThreadShell(threadId))?.pullRequests?.[0]?.watch,
          first,
        );
        const queuedWakes = Effect.map(orchestrator.getThreadProjection(threadId), ({ runs }) =>
          runs.filter((run) => run.status === "queued").map((run) => run.userMessageId),
        );
        assert.deepEqual(yield* queuedWakes, [
          MessageId.make(`${pullRequestWakeMessagePrefix(key)}first-${end}`),
        ]);

        if (end === "merged") {
          yield* orchestrator.dispatch({
            type: "thread.pull-request-watch.sync",
            commandId: CommandId.make(`pr-watch-queued-merged-${end}`),
            threadId,
            ...key,
            startedAt: started.startedAt,
            watch: null,
          });
        } else if (end === "unlink") {
          yield* orchestrator.dispatch({
            type: "thread.pull-request.unlink",
            commandId: CommandId.make(`pr-watch-queued-unlink-${end}`),
            threadId,
            ...key,
          });
        } else {
          yield* orchestrator.dispatch({
            type: "thread.pull-request.watch",
            commandId: CommandId.make(`pr-watch-queued-stop-${end}`),
            threadId,
            ...key,
            watching: false,
          });
        }
        assert.deepEqual(yield* queuedWakes, []);
      }),
  );

  it.effect("stops an issue watch with one wake after repeated read failures", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const threadId = ThreadId.make("runtime-issue-watch-unreadable");
      const projectId = ProjectId.make("issue-watch-unreadable-project");
      yield* seedProject({
        projectId,
        title: "Issue watch",
        workspaceRoot: "/workspace/issue-watch",
        defaultModelSelection: null,
        createdAt: "2026-10-01T00:00:00.000Z",
      });
      yield* orchestrator.dispatch({
        type: "thread.create",
        createdBy: "user",
        creationSource: "web",
        commandId: CommandId.make("issue-watch-unreadable-create"),
        threadId,
        projectId,
        title: "Issue watch",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
      });
      const issue = {
        tracker: IssueTrackerKind.make("jira"),
        host: "jira.example.com",
        scope: "OPS",
        key: "OPS-7",
      };
      yield* orchestrator.dispatch({
        type: "thread.issue.link",
        commandId: CommandId.make("issue-watch-unreadable-link"),
        threadId,
        ...issue,
        projectId,
        url: "https://jira.example.com/browse/OPS-7",
        displayKey: "OPS-7",
        title: "Rotate the keys",
        source: "agent",
      });
      yield* orchestrator.dispatch({
        type: "thread.issue.watch",
        commandId: CommandId.make("issue-watch-unreadable-watch"),
        threadId,
        ...issue,
        watching: true,
      });
      const reactor = yield* IssueWatchReactor.makeFromSource.pipe(
        Effect.provide(
          Layer.mergeAll(
            NodeServices.layer,
            NodeCrypto.layer,
            Layer.succeed(IssueWatchReactor.IssueWatchSource, {
              detail: () =>
                Effect.fail(new IssueOperationError({ operation: "detail", detail: "down" })),
              changedWithin: () => Effect.succeed(null),
            }),
          ),
        ),
      );
      // A watch never read is read every sweep, so each sweep counts one failure.
      for (let sweep = 1; sweep < IssueWatchReactor.ISSUE_WATCH_READ_FAILURE_LIMIT; sweep++)
        yield* reactor.sweep;
      assert.isDefined((yield* orchestrator.getThreadShell(threadId))?.issues?.[0]?.watch);
      yield* reactor.sweep;

      assert.isUndefined((yield* orchestrator.getThreadShell(threadId))?.issues?.[0]?.watch);
      const wakes = (yield* orchestrator.getThreadRecords(threadId, ["messages"])).messages.filter(
        (message) => message.notification != null,
      );
      assert.deepEqual(
        wakes.map((message) => message.notification?.summary),
        ["OPS-7: stopped watching, could not read it"],
      );
    }),
  );

  it.effect(
    "links an unlinked issue again only for a person, never from a pull request title",
    () =>
      Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
        const threadId = ThreadId.make("runtime-issue-relink");
        const projectId = ProjectId.make("issue-relink-project");
        yield* orchestrator.dispatch({
          type: "thread.create",
          createdBy: "user",
          creationSource: "web",
          commandId: CommandId.make("issue-relink-create"),
          threadId,
          projectId,
          title: "Issue links",
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: null,
        });
        const key = {
          tracker: IssueTrackerKind.make("github"),
          host: "GitHub.com",
          scope: "Pingdotgg/T3code",
          key: "42",
        };
        const link = (name: string, source: "pull-request" | "manual") =>
          orchestrator.dispatch({
            type: "thread.issue.link",
            commandId: CommandId.make(`issue-${name}`),
            threadId,
            ...key,
            projectId,
            url: "https://github.com/pingdotgg/t3code/issues/42",
            displayKey: "#42",
            title: "Issue links",
            source,
          });
        yield* link("link", "manual");
        yield* worker.drain();
        assert.lengthOf((yield* orchestrator.getThreadShell(threadId))?.issues ?? [], 1);
        yield* orchestrator.dispatch({
          type: "thread.issue.unlink",
          commandId: CommandId.make("issue-unlink"),
          threadId,
          ...key,
        });
        yield* link("relink-pull-request", "pull-request");
        yield* worker.drain();
        assert.deepEqual((yield* orchestrator.getThreadShell(threadId))?.issues, []);
        yield* link("relink-manual", "manual");
        yield* worker.drain();
        const relinked = (yield* orchestrator.getThreadProjection(threadId)).thread;
        assert.deepEqual(
          relinked.issues?.map(({ source }) => source),
          ["manual"],
        );
        assert.deepEqual(relinked.dismissedIssues, []);
      }),
  );
});
