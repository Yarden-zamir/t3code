import { expect, it } from "@effect/vitest";
import { AuthOrchestrationOperateScope, mcpClientScopes } from "@t3tools/contracts/auth";
import {
  CommandId,
  EnvironmentId,
  EventId,
  MessageId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import {
  ORCHESTRATION_V2_WS_METHODS,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2ServerCommand,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts/orchestrationV2";
import { WsRpcGroup } from "@t3tools/contracts/rpc";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import * as RpcTest from "effect/rpc/RpcTest";
import * as McpSchema from "effect/ai/McpSchema";
import * as McpServer from "effect/ai/McpServer";
import * as McpToolkitSupport from "../../../testkit/McpToolkitSupport.ts";
import * as RpcAuthorization from "../../auth/RpcAuthorization.ts";
import * as EventSink from "../../orchestration-v2/EventSink.ts";
import * as ProviderAdapterRegistry from "../../orchestration-v2/ProviderAdapterRegistry.ts";
import * as ThreadManagement from "../../orchestration-v2/ThreadManagementService.ts";
import * as DocumentText from "../../provider/DocumentText.ts";
import * as ScheduledTaskService from "../../scheduledTasks/ScheduledTaskService.ts";
import * as McpHttpServer from "../McpHttpServer.ts";
import * as McpInvocationContext from "../McpInvocationContext.ts";
import * as McpToolAccessTestkit from "../McpToolAccess.testkit.ts";

const environmentId = EnvironmentId.make("mcp-core-environment");

const threadId = ThreadId.make("mcp-core-thread");

const declaredFailure = (result: McpSchema.CallToolResult) => {
  const text = result.content[0];
  return result.isError === true && text?.type === "text" ? JSON.parse(text.text) : undefined;
};

const clientScope = (
  access: McpInvocationContext.McpClientCaller["access"],
  sessionId = "session-1",
): McpInvocationContext.McpInvocationScope => ({
  environmentId,
  requestNamespace: `client:${sessionId}`,
  thread: undefined,
  client: { sessionId, label: "Claude Code", access },
  issuedAt: 0,
  capabilities: new Set(["orchestration", "worktree", "pull-requests", "issues"]),
});

const client = McpSchema.McpServerClient.of({
  clientId: 1,
  protocolVersion: "2025-06-18",
  clientCapabilities: {},
  clientInfo: { name: "mcp-core", version: "1" },
  initializePayload: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "mcp-core", version: "1" },
  },
  getClient: Effect.die("unused"),
});

interface CoreSupportOptions {
  readonly adapterRegistry?: Layer.Layer<ProviderAdapterRegistry.ProviderAdapterRegistryV2>;
  readonly prefix?: string;
  readonly seedThreads?: ReadonlyArray<OrchestrationV2ThreadShell>;
  readonly wrapThreads?: (
    real: ThreadManagement.ThreadManagementService["Service"],
  ) => Partial<ThreadManagement.ThreadManagementService["Service"]>;
  readonly wrapScheduledTasks?: (
    real: ScheduledTaskService.ScheduledTaskService["Service"],
  ) => Partial<ScheduledTaskService.ScheduledTaskService["Service"]>;
}

const seedThreadsLayer = (shells: ReadonlyArray<OrchestrationV2ThreadShell>) =>
  Layer.effectDiscard(
    Effect.gen(function* () {
      if (shells.length === 0) return;
      const eventSink = yield* EventSink.EventSinkV2;
      const events: ReadonlyArray<OrchestrationV2DomainEvent> = shells.flatMap((shell, index) => {
        const threadEvent: OrchestrationV2DomainEvent = {
          id: EventId.make(`seed:core:thread:${index}`),
          type: "thread.created",
          threadId: shell.id,
          occurredAt: shell.createdAt,
          payload: McpToolAccessTestkit.idleThreadProjection(shell).thread,
        };
        if (shell.activeRunId === null) return [threadEvent];
        const runEvent: OrchestrationV2DomainEvent = {
          id: EventId.make(`seed:core:run:${index}`),
          type: "run.created",
          threadId: shell.id,
          runId: shell.activeRunId,
          occurredAt: shell.createdAt,
          payload: {
            id: shell.activeRunId,
            threadId: shell.id,
            ordinal: 1,
            providerInstanceId: shell.providerInstanceId,
            modelSelection: shell.modelSelection,
            providerThreadId: null,
            userMessageId: MessageId.make(`msg:core:${index}`),
            rootNodeId: null,
            activeAttemptId: null,
            status: "running",
            requestedAt: shell.createdAt,
            startedAt: null,
            completedAt: null,
            checkpointId: null,
            contextHandoffId: null,
          },
        };
        return [threadEvent, runEvent];
      });
      yield* eventSink.write({ events });
    }),
  );

const layerCoreSupport = (options: CoreSupportOptions = {}) => {
  const layerBase = McpToolkitSupport.makeMcpTestBaseLayer({
    ...(options.adapterRegistry ? { adapterRegistry: options.adapterRegistry } : {}),
    prefix: options.prefix ?? "t3-mcp-core-",
    name: "mcp-core",
    environmentDescriptor: {
      environmentId,
      label: "Test",
      platform: { os: "linux", arch: "x64" },
      serverVersion: "0.0.0",
      capabilities: { repositoryIdentity: false },
    },
  });
  const layerSupport = seedThreadsLayer(options.seedThreads ?? []).pipe(
    Layer.provideMerge(layerBase),
  );
  const layerThreads =
    options.wrapThreads === undefined
      ? Layer.empty
      : Layer.effect(
          ThreadManagement.ThreadManagementService,
          Effect.map(ThreadManagement.ThreadManagementService, (real) =>
            ThreadManagement.ThreadManagementService.of({
              ...real,
              ...options.wrapThreads!(real),
            }),
          ),
        ).pipe(Layer.provide(layerSupport));
  const layerScheduledTasks =
    options.wrapScheduledTasks === undefined
      ? Layer.empty
      : Layer.effect(
          ScheduledTaskService.ScheduledTaskService,
          Effect.map(ScheduledTaskService.ScheduledTaskService, (real) =>
            ScheduledTaskService.ScheduledTaskService.of({
              ...real,
              ...options.wrapScheduledTasks!(real),
            }),
          ),
        ).pipe(Layer.provide(layerSupport));

  return Layer.mergeAll(
    layerSupport,
    layerThreads,
    layerScheduledTasks,
    DocumentText.layer.pipe(Layer.provide(layerSupport)),
    FetchHttpClient.layer,
  );
};

const layerThreadServer = (options: CoreSupportOptions = {}) =>
  McpHttpServer.layerThreadToolkit.pipe(
    Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
    Layer.provide(layerCoreSupport(options)),
  );

// Fork: an MCP client grant and the same user grant decide a snooze alike.
it.effect.each(["auto", "read-only"] as const)(
  "a user and an MCP client with the same %s grant get the same snooze decision",
  (access) => {
    const method = ORCHESTRATION_V2_WS_METHODS.dispatchCommand;
    const group = WsRpcGroup.omit(
      ...[...WsRpcGroup.requests.keys()].filter(
        (tag): tag is Exclude<keyof typeof RpcAuthorization.RPC_REQUIRED_SCOPES, typeof method> =>
          tag !== method,
      ),
    );
    const target = McpToolAccessTestkit.liveThreadShell(threadId, { runtimeMode: "auto" });
    const commands: OrchestrationV2ServerCommand[] = [];
    const dispatch = (command: OrchestrationV2ServerCommand) =>
      Effect.sync(() => {
        commands.push(command);
        return { sequence: commands.length, storedEvents: [] };
      });

    return Effect.gen(function* () {
      const rpc = yield* RpcTest.makeClient(group).pipe(
        Effect.provide(
          Layer.merge(
            group.toLayerHandler(method, dispatch),
            RpcAuthorization.layer(mcpClientScopes(access)),
          ),
        ),
      );
      const params = { threadId, snoozedUntil: "2030-01-02T03:04:05.000Z" };
      const user = yield* rpc[method]({
        type: "thread.snooze",
        commandId: CommandId.make("user-snooze"),
        ...params,
      }).pipe(Effect.result);
      const server = yield* McpServer.McpServer;
      const agent = yield* server
        .callTool({ name: "t3_thread_organize", arguments: { action: "snooze", ...params } })
        .pipe(
          Effect.provideService(McpInvocationContext.McpInvocationContext, clientScope(access)),
          Effect.provideService(McpSchema.McpServerClient, client),
        );
      if (access === "read-only") {
        expect(user).toMatchObject({
          _tag: "Failure",
          failure: {
            _tag: "EnvironmentAuthorizationError",
            requiredPermission: AuthOrchestrationOperateScope,
          },
        });
        expect(declaredFailure(agent)).toMatchObject({ code: "capability_denied" });
        expect(commands).toEqual([]);
      } else {
        expect(user).toMatchObject({ _tag: "Success", success: { sequence: 1 } });
        expect(agent.structuredContent).toEqual({ sequence: 2 });
        const expected = { type: "thread.snooze", commandId: expect.any(String), ...params };
        expect(commands).toEqual([expected, expected]);
      }
    }).pipe(
      Effect.provide(
        layerThreadServer({ seedThreads: [target], wrapThreads: () => ({ dispatch }) }),
      ),
    );
  },
);
