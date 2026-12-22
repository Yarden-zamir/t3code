import { expect, it } from "@effect/vitest";
import {
  AuthOrchestrationOperateScope,
  CommandId,
  EnvironmentId,
  mcpClientScopes,
  ORCHESTRATION_V2_WS_METHODS,
  type OrchestrationV2ServerCommand,
  ThreadId,
  WsRpcGroup,
} from "@t3tools/contracts";
import { McpSchema, McpServer } from "effect/ai";
import * as Effect from "effect/Effect";
import { FetchHttpClient } from "effect/http";
import * as Layer from "effect/Layer";
import * as RpcTest from "effect/rpc/RpcTest";

import * as McpToolkitSupport from "../../../testkit/McpToolkitSupport.ts";
import { threadCreatedEvent } from "../../../testkit/PersistenceFixtures.ts";
import * as RpcAuthorization from "../../auth/RpcAuthorization.ts";
import * as EventSink from "../../orchestration-v2/EventSink.ts";
import * as ThreadManagement from "../../orchestration-v2/ThreadManagementService.ts";
import * as DocumentText from "../../provider/DocumentText.ts";
import * as McpHttpServer from "../McpHttpServer.ts";
import * as McpInvocationContext from "../McpInvocationContext.ts";
import * as McpToolAccessTestkit from "../McpToolAccess.testkit.ts";

const threadId = ThreadId.make("mcp-core-fork-thread");

const declaredFailure = (result: McpSchema.CallToolResult) => {
  const text = result.content[0];
  return result.isError === true && text?.type === "text" ? JSON.parse(text.text) : undefined;
};

const clientScope = (
  access: McpInvocationContext.McpClientCaller["access"],
): McpInvocationContext.McpInvocationScope => ({
  environmentId: EnvironmentId.make("mcp-core-fork-environment"),
  requestNamespace: "client:session-1",
  thread: undefined,
  client: { sessionId: "session-1", label: "Claude Code", access },
  issuedAt: 0,
  capabilities: new Set(["orchestration"]),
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

/** The thread tools over one auto-mode thread, with `dispatch` in place of the orchestrator. */
const layerThreadServer = (
  dispatch: ThreadManagement.ThreadManagementService["Service"]["dispatch"],
) => {
  const thread = McpToolAccessTestkit.liveThreadShell(threadId, { runtimeMode: "auto" });
  const layerBase = Layer.effectDiscard(
    Effect.gen(function* () {
      yield* (yield* EventSink.EventSinkV2).write({
        events: [
          threadCreatedEvent(
            "seed:core-fork",
            McpToolAccessTestkit.idleThreadProjection(thread).thread,
          ),
        ],
      });
    }),
  ).pipe(Layer.provideMerge(McpToolkitSupport.makeMcpTestBaseLayer({ name: "mcp-core-fork" })));
  const layerThreads = Layer.effect(
    ThreadManagement.ThreadManagementService,
    Effect.map(ThreadManagement.ThreadManagementService, (real) =>
      ThreadManagement.ThreadManagementService.of({
        ...real,
        dispatch,
      }),
    ),
  ).pipe(Layer.provide(layerBase));
  return McpHttpServer.layerThreadToolkit.pipe(
    Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
    Layer.provide(
      Layer.mergeAll(
        layerBase,
        layerThreads,
        DocumentText.layer.pipe(Layer.provide(layerBase)),
        FetchHttpClient.layer,
      ),
    ),
  );
};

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
    }).pipe(Effect.provide(layerThreadServer(dispatch)));
  },
);
