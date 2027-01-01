import { expect, it } from "@effect/vitest";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";
import * as HttpBody from "effect/http/HttpBody";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpRouter from "effect/http/HttpRouter";

import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as McpHttpServer from "./McpHttpServer.ts";
import * as McpInvocationContext from "./McpInvocationContext.ts";
import * as McpSessionRegistry from "./McpSessionRegistry.ts";
import * as McpToolAccess from "./McpToolAccess.ts";
import * as McpToolAccessTestkit from "./McpToolAccess.testkit.ts";

it.effect(
  "serves a delegated app only its tools, and nothing once its access is withdrawn",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const clientToken = "client-payload.client-signature";
        let forbidden = false;
        const clientScope: McpInvocationContext.McpInvocationScope = {
          environmentId: EnvironmentId.make("environment-mcp-test"),
          requestNamespace: "client:linked",
          thread: undefined,
          client: {
            sessionId: "linked",
            label: "T3 Code · laptop",
            access: "auto",
            delegation: {
              identity: {
                connectionId: "app",
                entryPlaceId: "vps",
                memberId: "member",
                op: "t3.mcp.auto",
              },
              local: false,
              access: "auto",
              targets: [],
              current: Effect.succeed(true),
              awaitLoss: Effect.never,
            },
          },
          capabilities: new Set(["orchestration"]),
          issuedAt: 1,
        };
        const ProbeToolkit = Toolkit.make(
          Tool.make("probe", {
            success: Schema.Struct({ ran: Schema.Boolean }),
            failure: OrchestratorMcpFailure,
            failureMode: "return",
            dependencies: [
              McpInvocationContext.McpInvocationContext,
              ThreadManagementService.ThreadManagementService,
            ],
          }),
        );
        const serverLayer = McpHttpServer.layerMcpTransport(
          McpHttpServer.toolkitRegistration(
            ProbeToolkit,
            McpToolAccess.toLayer(ProbeToolkit, {
              probe: McpToolAccess.reads(() => Effect.succeed({ ran: true })),
            }),
          ),
        ).pipe(
          Layer.provide(ServerSettings.layerTest()),
          Layer.provide(McpToolAccessTestkit.liveThreadsLayer),
          Layer.provide(
            Layer.mock(McpSessionRegistry.McpSessionRegistry)({
              resolve: () => Effect.undefined,
            }),
          ),
          Layer.provide(
            Layer.succeed(McpHttpServer.McpClientAuthenticator, {
              authenticate: (request) =>
                Effect.succeed(
                  request.headers.authorization === `Bearer ${clientToken}`
                    ? forbidden
                      ? ("forbidden" as const)
                      : clientScope
                    : undefined,
                ),
            }),
          ),
        );
        yield* HttpRouter.serve(serverLayer, { disableListenLog: true, disableLogger: true }).pipe(
          Layer.build,
        );
        const httpClient = yield* HttpClient.HttpClient;
        const stateless = (method: string, id?: number) =>
          httpClient.post("/mcp", {
            headers: {
              authorization: "Bearer " + clientToken,
              accept: "application/json, text/event-stream",
              "mcp-method": method,
              "mcp-protocol-version": "2026-07-28",
            },
            body: HttpBody.text(
              JSON.stringify({
                jsonrpc: "2.0",
                method,
                id,
                params: {
                  _meta: {
                    "io.modelcontextprotocol/protocolVersion": "2026-07-28",
                    "io.modelcontextprotocol/clientCapabilities": {},
                    "io.modelcontextprotocol/clientInfo": { name: "probe", version: "1.0.0" },
                  },
                },
              }),
              "application/json",
            ),
          });
        expect((yield* stateless("server/discover", 1)).status).toBe(200);
        expect((yield* stateless("notifications/roots/list_changed")).status).toBe(202);
        expect((yield* stateless("notifications/roots/list_changed", 2)).status).toBe(403);
        expect((yield* stateless("resources/list", 3)).status).toBe(403);
        forbidden = true;
        expect((yield* stateless("server/discover", 4)).status).toBe(403);
      }),
    ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);
