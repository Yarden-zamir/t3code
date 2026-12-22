import { describe, expect, it } from "@effect/vitest";
import {
  EnvironmentId,
  EventId,
  IssueTrackerAccountId,
  type IssueTrackerBindProjectInput,
  IssueTrackerKind,
  ProjectId,
  ProviderInstanceId,
  type RuntimeMode,
  ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";

import * as McpToolkitSupport from "../../../../testkit/McpToolkitSupport.ts";
import * as IssueService from "../../../issue/IssueService.ts";
import * as IssueTrackerConnections from "../../../issue/IssueTrackerConnections.ts";
import * as IssueTrackerRegistry from "../../../issue/IssueTrackerRegistry.ts";
import * as ProjectStore from "../../../orchestration-v2/ProjectStore.ts";
import * as ThreadIssueService from "../../../orchestration-v2/ThreadIssueService.ts";
import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";
import * as IssueTrackerBindings from "../../../persistence/IssueTrackerBindings.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { liveThreadShell } from "../../McpToolAccess.testkit.ts";
import * as IssuesHandlers from "./handlers.ts";
import { IssuesToolkit } from "./tools.ts";

const PROJECT_ID = ProjectId.make("project:issues-fork");
const createdAt = "2026-08-01T00:00:00.000Z";

const seedProject = Layer.effectDiscard(
  Effect.flatMap(ProjectStore.ProjectStoreV2, (projects) =>
    projects.apply({
      sequence: 1,
      eventId: EventId.make("seed:project:issues-fork"),
      aggregateKind: "project",
      aggregateId: PROJECT_ID,
      occurredAt: createdAt,
      commandId: null,
      causationEventId: null,
      correlationId: null,
      metadata: {},
      type: "project.created",
      payload: {
        projectId: PROJECT_ID,
        title: "Project",
        workspaceRoot: "/workspace/project",
        defaultModelSelection: null,
        scripts: [],
        createdAt,
        updatedAt: createdAt,
      },
    }),
  ),
);

/** Calls `bind_issue_tracker` as a live thread in `runtimeMode`, over the given connections. */
const makeHarness = Effect.fnUntraced(function* (options: {
  readonly connections: Pick<
    IssueTrackerConnections.IssueTrackerConnections["Service"],
    "list" | "bindProject"
  >;
  readonly callerRuntimeMode?: RuntimeMode;
}) {
  const layerBase = seedProject.pipe(
    Layer.provideMerge(McpToolkitSupport.makeMcpTestBaseLayer({ name: "mcp-issues-fork" })),
  );
  const layerThreads = Layer.effect(
    ThreadManagement.ThreadManagementService,
    Effect.map(ThreadManagement.ThreadManagementService, (real) =>
      ThreadManagement.ThreadManagementService.of({
        ...real,
        getThreadShell: (id) =>
          Effect.succeed(
            liveThreadShell(id, { runtimeMode: options.callerRuntimeMode ?? "full-access" }),
          ),
      }),
    ),
  ).pipe(Layer.provide(layerBase));
  const built = yield* Layer.build(
    McpToolAccess.HandlersLayer.layer(IssuesHandlers.layer).pipe(
      Layer.provideMerge(ThreadIssueService.layer),
      Layer.provideMerge(IssueService.layer),
      Layer.provideMerge(
        Layer.mergeAll(
          IssueTrackerBindings.layer,
          Layer.succeed(
            IssueTrackerRegistry.IssueTrackerRegistry,
            IssueTrackerRegistry.fromTrackers([]),
          ),
          Layer.succeed(IssueTrackerConnections.IssueTrackerConnections, {
            connect: () => Effect.die("unused"),
            ...options.connections,
          }),
        ),
      ),
      Layer.provideMerge(layerThreads),
      Layer.provideMerge(layerBase),
    ),
  );
  const toolkit = yield* IssuesToolkit.pipe(Effect.provideContext(built));
  const call = (
    name: "bind_issue_tracker",
    params: Parameters<typeof toolkit.handle<"bind_issue_tracker">>[1],
    capabilities: ReadonlyArray<McpInvocationContext.McpCapability>,
  ) =>
    toolkit.handle(name, params).pipe(
      Stream.unwrap,
      Stream.runCollect,
      Effect.map((chunk) => chunk.at(-1)!.result),
      Effect.provideService(McpInvocationContext.McpInvocationContext, {
        environmentId: EnvironmentId.make("environment:issues-fork"),
        requestNamespace: "provider-session-1",
        thread: {
          threadId: ThreadId.make("thread:issues-fork"),
          providerSessionId: "provider-session-1",
          providerInstanceId: ProviderInstanceId.make("codex"),
        },
        client: undefined,
        capabilities: new Set(capabilities),
        issuedAt: 1,
      }),
      Effect.provideContext(built),
    );
  return { call };
});

describe("issue toolkit handlers", () => {
  it.effect("binds projects for a full-access caller and unbinds with the binding's account", () =>
    Effect.gen(function* () {
      const jira = IssueTrackerKind.make("jira");
      const work = IssueTrackerAccountId.make("work");
      const calls = yield* Ref.make<ReadonlyArray<IssueTrackerBindProjectInput>>([]);
      const connections: Parameters<typeof makeHarness>[0]["connections"] = {
        list: Effect.succeed({
          trackers: [
            {
              tracker: jira,
              displayName: "Jira",
              host: "atlassian.net",
              scopeNoun: "project",
              credential: { label: "API token", helpUrl: null },
              connected: true,
              account: "user",
              detail: null,
              scopes: [{ key: "QCDI", name: "Data Integration" }],
            },
          ],
          bindings: {},
          accountBindings: { [PROJECT_ID]: { tracker: jira, accountId: work, scope: "OLD" } },
        }),
        bindProject: (input) => Ref.update(calls, (recorded) => [...recorded, input]),
      };
      const limited = yield* makeHarness({ connections, callerRuntimeMode: "auto-accept-edits" });
      const binding = { tracker: jira, scope: "QCDI", additionalScopes: ["QCDX"] };
      const caps: ReadonlyArray<McpInvocationContext.McpCapability> = ["issues", "orchestration"];
      expect(
        yield* limited
          .call("bind_issue_tracker", { projectIds: [PROJECT_ID], binding }, caps)
          .pipe(Effect.flip),
      ).toMatchObject({
        code: "capability_denied",
        message: expect.stringContaining("full-access"),
      });
      expect(yield* Ref.get(calls)).toEqual([]);

      const harness = yield* makeHarness({ connections });
      expect(
        yield* harness.call("bind_issue_tracker", { projectIds: [PROJECT_ID], binding }, caps),
      ).toEqual({
        projects: [
          { projectId: PROJECT_ID, previous: { tracker: jira, accountId: work, scope: "OLD" } },
        ],
        unlistedScopes: ["QCDX"],
      });
      // The service ignores an unbind that does not name the account the binding was made with.
      yield* harness.call("bind_issue_tracker", { projectIds: [PROJECT_ID], binding: null }, caps);
      expect(
        yield* harness
          .call("bind_issue_tracker", { projectIds: [ProjectId.make("gone")], binding }, caps)
          .pipe(Effect.flip),
      ).toMatchObject({ _tag: "IssueProjectNotFoundError", projectId: "gone" });
      expect(yield* Ref.get(calls)).toEqual([
        { projectId: PROJECT_ID, binding },
        { projectId: PROJECT_ID, binding: null, accountId: work },
      ]);
    }),
  );
});
