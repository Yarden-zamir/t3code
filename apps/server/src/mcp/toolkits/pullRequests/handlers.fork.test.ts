import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  CommandId,
  EnvironmentId,
  EventId,
  MessageId,
  ProjectId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2DomainEvent } from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { PullRequestSummary } from "@t3tools/contracts/pullRequest";
import { assert, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as McpToolkitSupport from "../../../../testkit/McpToolkitSupport.ts";
import {
  gitManagerTestLayer,
  pullRequestServiceTestLayer,
} from "../../../../testkit/PullRequestFixtures.ts";
import { CodexProviderCapabilities } from "../../../orchestration-v2/Adapters/CodexAdapterSupport.ts";
import * as AgentPullRequestEnds from "../../../orchestration-v2/AgentPullRequestEnds.ts";
import * as Orchestrator from "../../../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../../../orchestration-v2/ProjectionStore.ts";
import * as ProviderAdapterRegistry from "../../../orchestration-v2/ProviderAdapterRegistry.ts";
import * as PullRequestSyncReactor from "../../../orchestration-v2/PullRequestSyncReactor.ts";
import * as PullRequestReviewGuideService from "../../../pullRequest/PullRequestReviewGuideService.ts";
import * as PullRequestWatchService from "../../../pullRequest/PullRequestWatchService.ts";
import * as WorkspaceFolders from "../../../workspace/WorkspaceFolders.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import * as PullRequestsHandlers from "./handlers.ts";
import { PullRequestsToolkit } from "./tools.ts";

const instanceId = ProviderInstanceId.make("codex");
const projectId = ProjectId.make("project-1");
const lead = ThreadId.make("lead");
const layerBase = WorkspaceFolders.layer.pipe(
  Layer.provideMerge(
    McpToolkitSupport.makeMcpTestBaseLayer({
      prefix: "t3-mcp-prs-fork-",
      adapterRegistry: ProviderAdapterRegistry.layerFromAdapters([
        McpToolkitSupport.makeScriptedProviderAdapter({
          instanceId,
          driver: ProviderDriverKind.make("codex"),
          model: "gpt-5",
          cwd: process.cwd(),
          capabilities: CodexProviderCapabilities,
          turns: [],
        }),
      ]),
    }),
  ),
);
const project = {
  id: projectId,
  title: "Project",
  workspaceRoot: "/workspace/project",
  defaultModelSelection: null,
  scripts: [],
  repositoryIdentity: {
    canonicalKey: "github.com/acme/app",
    locator: {
      source: "git-remote" as const,
      remoteName: "origin",
      remoteUrl: "git@github.com:acme/app.git",
    },
    provider: "github" as const,
    displayName: "acme/app",
    owner: "acme",
    name: "app",
  },
  createdAt: "2026-08-01T00:00:00.000Z",
  updatedAt: "2026-08-01T00:00:00.000Z",
};

const noGuide = { guide: null, run: null, currentHeadSha: "head-7" };

const createLead = Effect.gen(function* () {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  yield* orchestrator.dispatch({
    type: "thread.create",
    commandId: CommandId.make("create:lead"),
    threadId: lead,
    projectId,
    title: "Lead",
    modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5" },
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: "feature",
    worktreePath: null,
    createdBy: "user",
    creationSource: "web",
  });
  // The tool answers only a thread that runs.
  yield* orchestrator.dispatch({
    type: "message.dispatch",
    commandId: CommandId.make("send:lead"),
    threadId: lead,
    messageId: MessageId.make("message:lead"),
    text: "Merge the stack",
    attachments: [],
    createdBy: "user",
    creationSource: "web",
    dispatchMode: { type: "start_immediately" },
  });
});

const createWatcher = (name: string, repository: string, number: number, parent = lead) =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const thread = yield* projections.getThread(lead);
    const id = ThreadId.make(name);
    yield* projections.apply({
      type: "thread.created",
      id: EventId.make(`created:${name}`),
      threadId: id,
      occurredAt: yield* DateTime.now,
      payload: {
        ...thread,
        id,
        lineage: { ...thread.lineage, parentThreadId: parent, relationshipToParent: "subagent" },
      },
    } as OrchestrationV2DomainEvent);
    yield* orchestrator.dispatch({
      type: "thread.pull-request.watch",
      commandId: CommandId.make(`watch:${name}`),
      threadId: id,
      host: "github.com",
      repository,
      number,
      watching: true,
      link: { url: `https://github.com/${repository}/pull/${number}`, source: "agent" },
    });
    return id;
  });

const isWatching = (threadId: ThreadId) =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const shell = yield* orchestrator.getThreadShell(threadId);
    return shell?.pullRequests?.some((link) => link.watch !== undefined) === true;
  });

const layer = (id: number) => ({
  number: id,
  state: "open" as const,
  headSha: `head-${id}`,
  headBranch: `layer-${id}`,
});

it.effect.each([
  ["confirmed by the merge", "merged", "merged"],
  ["confirmed by a later read", undefined, "merged"],
  ["that the host only queued", "open", "open"],
] as const)(
  "a stack merge without a number, %s, stops exactly the watches it merged",
  ([, answer, state]) =>
    Effect.gen(function* () {
      yield* createLead;
      const lower = yield* createWatcher("lower", "acme/app", 6);
      const top = yield* createWatcher("top", "acme/app", 7, lower);
      const above = yield* createWatcher("above", "acme/app", 8);
      const elsewhere = yield* createWatcher("elsewhere", "acme/other", 7);
      const summary = {
        number: 7,
        repository: "acme/app",
        url: "https://github.com/acme/app/pull/7",
        headBranch: "feature",
        state,
      } as unknown as PullRequestSummary;
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      yield* orchestrator.dispatch({
        type: "thread.pull-request.link",
        commandId: CommandId.make("link:lead"),
        threadId: lead,
        host: "github.com",
        repository: "acme/app",
        number: 7,
        url: "https://github.com/acme/app/pull/7",
        source: "created",
      });
      const layerDependencies = Layer.mergeAll(
        NodeServices.layer,
        gitManagerTestLayer({}),
        pullRequestServiceTestLayer({
          addressedProject: () => Effect.succeed(project as never),
          summary: () => Effect.succeed(summary),
          stack: () =>
            Effect.succeed({
              id: "stack-1",
              number: 1,
              url: "https://github.com/acme/app/stacks/1",
              base: "main",
              layers: [layer(6), layer(7), layer(8)],
            }),
          runAction: () => Effect.succeed(answer === undefined ? undefined : summary),
        }),
        Layer.succeed(PullRequestReviewGuideService.PullRequestReviewGuideService, {
          get: () => Effect.succeed(noGuide),
          generate: () => Effect.succeed({ ...noGuide, started: false }),
        }),
        Layer.succeed(McpInvocationContext.McpInvocationContext, {
          environmentId: EnvironmentId.make("env-local"),
          requestNamespace: "session",
          thread: {
            threadId: lead,
            providerSessionId: "session",
            providerInstanceId: ProviderInstanceId.make("codex"),
          },
          client: undefined,
          capabilities: new Set(["pull-requests" as const]),
          issuedAt: 1,
        }),
      );
      const toolkit = yield* PullRequestsToolkit.pipe(
        Effect.provide(
          McpToolAccess.HandlersLayer.layer(PullRequestsHandlers.layer).pipe(
            Layer.provide(
              Layer.mergeAll(
                PullRequestSyncReactor.layer,
                PullRequestWatchService.layer,
                AgentPullRequestEnds.layer,
              ),
            ),
            Layer.provide(layerDependencies),
          ),
        ),
      );
      yield* toolkit
        .handle("pull_request_merge", { expectedHeadSha: "head-7", stack: true })
        .pipe(Stream.unwrap, Stream.runDrain, Effect.provide(layerDependencies));
      const watching = yield* Effect.forEach([lower, top, above, elsewhere], isWatching);
      assert.deepEqual(
        watching,
        state === "merged" ? [false, false, true, true] : [true, true, true, true],
      );
    }).pipe(Effect.provide(layerBase)),
);
