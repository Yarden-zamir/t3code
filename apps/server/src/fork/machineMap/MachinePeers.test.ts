// A real Unix socket stands in for the kitshn link proxy, with a real T3 server's link routes
// and auth behind it where a test needs the other machine.
// oxlint-disable effecttsgo/node-builtin-import -- tests use real temporary files.
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import { AuthAccessTokenType, AuthStandardClientScopes } from "@t3tools/contracts/auth";
import { AuthSessionId, EnvironmentId, ThreadId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import { EnvironmentHttpApi } from "@t3tools/contracts/environmentHttp";
import { MachineId, machineSessionSubject } from "@t3tools/contracts/machineMap";
import { PEER_LINK_THREAD_ITEM_ROUTE, PeerLinkError } from "@t3tools/contracts/peerLink";
import { describe, expect, it } from "@effect/vitest";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServer from "effect/http/HttpServer";
import * as HttpApi from "effect/http-api/HttpApi";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";

import * as EnvironmentAuth from "../../auth/EnvironmentAuth.ts";
import * as AuthHttp from "../../auth/http.ts";
import * as ServerEnvironment from "../../environment/ServerEnvironment.ts";
import * as ThreadManagement from "../../orchestration-v2/ThreadManagementService.ts";
import * as OrchestrationEventStore from "../../persistence/OrchestrationEventStore.ts";
import { sendBundle } from "../../peer/handoff/ThreadHandoff.ts";
import * as PeerHttp from "../../peer/http.ts";
import * as LinkThreadHttp from "../../peer/linkThreadHttp.ts";
import * as PeerClientPairing from "../../peer/PeerClientPairing.ts";
import * as PeerLinks from "../../peer/PeerLinks.ts";
import { descriptorOf, layerEnvironmentAuth } from "../../peer/PeerLinks.testkit.ts";
import * as PeerMcpClient from "../../peer/PeerMcpClient.ts";
import * as PeerThreadRelay from "../../peer/PeerThreadRelay.ts";
import type * as KitshnConnection from "../kitshn/KitshnConnection.ts";
import * as KitshnProvider from "../kitshn/KitshnProvider.ts";
import * as KitshnGrants from "../kitshn/KitshnGrants.ts";
import { appLevelScopes } from "../kitshn/kitshnGrantRules.ts";
import { FORWARD_PREFIX, decodeForwarded } from "../kitshn/KitshnMcpGrants.ts";
import { base64UrlDecodeUtf8 } from "../../auth/utils.ts";
import * as McpInvocationContext from "../../mcp/McpInvocationContext.ts";
import { machineOfRequestNamespace, machineRequestNamespace } from "./machineAccess.ts";
import {
  KitshnAuditName,
  layer,
  linkTargets,
  peerMcpClientLayer,
  socketClient,
  withAuditName,
} from "./MachinePeers.ts";

/**
 * A copy of `linkTarget` in kitshn `packages/daemon/src/v3/link.ts` (main 48592d89), the daemon
 * side of the link path contract. Copy it again when kitshn changes how it routes a link path.
 */
function kitshnLinkTarget(
  peers: ReadonlyArray<{ cardId: string; address: string }>,
  url: URL,
  scheme: "https" | "http" = "https",
): { readonly target: URL } | { readonly error: string; readonly status: number } {
  const [, cardId = "", ...rest] = url.pathname.split("/");
  const peer = peers.find((candidate) => candidate.cardId === cardId);
  if (peer === undefined) return { error: `this machine reaches no card ${cardId}.`, status: 403 };
  const target = new URL(`${scheme}://${peer.address}/${rest.join("/")}${url.search}`);
  if (target.host !== peer.address)
    return { error: `${url.pathname} leaves ${peer.address}.`, status: 400 };
  return { target };
}

const peer = (machineId: string, level: "view" | "use" | "control" = "control") => ({
  cardId: `card-${machineId}`,
  machineId,
  address: `t3-${machineId}.example.com`,
  capabilities: ["external:t3"],
  level,
});

describe("linkTargets", () => {
  it("links each T3 card with the access of its level, preferring its name to its address", () => {
    expect(
      linkTargets([
        { ...peer("vps"), machineName: "  Cargo\nserver  " },
        peer("nas", "view"),
        { ...peer("odd"), address: "odd.example.com/path" },
      ]),
    ).toEqual([
      {
        machine: { id: "vps", name: "Cargo server" },
        origin: "http://link/card-vps",
        urls: ["https://t3-vps.example.com"],
        access: "full-access",
      },
      {
        machine: { id: "nas", name: "t3-nas.example.com" },
        origin: "http://link/card-nas",
        urls: ["https://t3-nas.example.com"],
        access: "read-only",
      },
      // A client cannot reach an address that is not a bare host.
      {
        machine: { id: "odd", name: "odd.example.com/path" },
        origin: "http://link/card-odd",
        urls: [],
        access: "full-access",
      },
    ]);
  });

  it("skips a card without external:t3 and a peer that names no level", () => {
    const { level: _level, ...noLevel } = peer("old");
    expect(linkTargets([{ ...peer("site"), capabilities: ["workload"] }, noLevel])).toEqual([]);
  });

  it("builds an origin that the kitshn link proxy routes to the address of the card", () => {
    const peers = [peer("vps")];
    const [target] = linkTargets(peers);
    const routed = kitshnLinkTarget(
      peers,
      new URL(`${target?.origin}/.well-known/t3/environment?x=1`),
    );
    expect(routed).toEqual({
      target: new URL("https://t3-vps.example.com/.well-known/t3/environment?x=1"),
    });
  });
});

it.effect("names the tool of a forwarded call for the link proxy audit (K-1610)", () =>
  Effect.gen(function* () {
    const request = HttpClientRequest.post("http://link/card-vps/mcp");
    const named = yield* withAuditName(request).pipe(
      Effect.provideService(KitshnAuditName, "t3_thread_read"),
    );
    expect(named.headers["kitshn-audit-name"]).toBe("t3_thread_read");
    expect((yield* withAuditName(request)).headers["kitshn-audit-name"]).toBeUndefined();
  }),
);

it("names the source machine of a machine session namespace", () => {
  const namespace = machineRequestNamespace({
    machineId: MachineId.make("vps:1"),
    sessionId: "session",
  });
  expect(machineOfRequestNamespace(namespace)).toBe("vps:1");
  expect(machineOfRequestNamespace("provider:thread")).toBeUndefined();
});

describe("socketClient (K-1609)", () => {
  it.live("sends the request through the socket, not to the host name of the URL", () =>
    Effect.gen(function* () {
      const folder = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-link-"));
      const socketPath = NodePath.join(folder, "link.sock");
      const server = NodeHttp.createServer((request, response) => {
        let body = "";
        request.on("data", (chunk: Buffer) => (body += chunk.toString()));
        request.on("end", () => response.end(JSON.stringify({ path: request.url, body })));
      });
      yield* Effect.acquireRelease(
        Effect.callback<void>((resume) => {
          server.listen(socketPath, () => resume(Effect.void));
        }),
        () =>
          Effect.sync(() => {
            server.close();
            NodeFS.rmSync(folder, { recursive: true, force: true });
          }),
      );
      // `link` is not a DNS name: only the socket can answer.
      const response = yield* socketClient(socketPath).execute(
        HttpClientRequest.get("http://link/card-vps/.well-known/t3/environment"),
      );
      expect(yield* response.json).toEqual({
        path: "/card-vps/.well-known/t3/environment",
        body: "",
      });
      // A pairing request sends a form body.
      const posted = yield* socketClient(socketPath).execute(
        HttpClientRequest.post("http://link/card-vps/oauth/token").pipe(
          HttpClientRequest.bodyUrlParams({ grant_type: "x" }),
        ),
      );
      expect(yield* posted.json).toEqual({ path: "/card-vps/oauth/token", body: "grant_type=x" });
    }).pipe(Effect.scoped),
  );
});

describe("peerMcpClientLayer", () => {
  // The orchestration runtime builds upstream's `PeerMcpClient.layer` over its database links first.
  it.effect("calls through the kitshn links when another client over other links is memoized", () =>
    Effect.gen(function* () {
      const posted: Array<string> = [];
      const peer = HttpClient.make((request) => {
        posted.push(request.url);
        const answer = {
          jsonrpc: "2.0",
          id: 1,
          result: { content: [{ type: "text", text: JSON.stringify({ ok: true }) }] },
        };
        return Effect.succeed(
          HttpClientResponse.fromWeb(
            request,
            Response.json(answer, { headers: { "mcp-session-id": "session-1" } }),
          ),
        );
      });
      const linksThat = (resolve: PeerLinks.PeerLinks["Service"]["resolve"]) =>
        ({
          resolve,
          recordOutcome: () => Effect.void,
          recordExpiry: () => Effect.void,
        }) as Pick<
          PeerLinks.PeerLinks["Service"],
          "resolve" | "recordOutcome" | "recordExpiry"
        > as PeerLinks.PeerLinks["Service"];
      const databaseLinks = linksThat(() =>
        Effect.fail(new PeerLinkError({ reason: "unknown_link", message: "not linked" })),
      );
      const at = DateTime.makeUnsafe(0);
      const kitshnLinks = linksThat((environmentId) =>
        Effect.succeed({
          link: {
            environmentId,
            label: "VPS",
            urls: ["http://link/card-vps"],
            access: "auto",
            linkedAt: at,
            expiresAt: at,
            lastReachedAt: null,
            lastError: null,
          },
          url: "http://link/card-vps",
          token: "session-token",
          capabilities: { repositoryIdentity: true },
          httpClient: HttpClient.make(() => Effect.die("PeerMcpClient sends with its own client")),
        }),
      );
      const memoMap = yield* Layer.makeMemoMap;
      const scope = yield* Effect.scope;
      yield* Layer.buildWithMemoMap(
        PeerMcpClient.layer.pipe(
          Layer.provide(Layer.succeed(PeerLinks.PeerLinks, databaseLinks)),
          Layer.provide(Layer.succeed(HttpClient.HttpClient, peer)),
        ),
        memoMap,
        scope,
      );
      const built = yield* Layer.buildWithMemoMap(
        peerMcpClientLayer(kitshnLinks, peer),
        memoMap,
        scope,
      );
      const result = yield* Context.get(built, PeerMcpClient.PeerMcpClient).call({
        environmentId: EnvironmentId.make("env-vps"),
        tool: "t3_thread_list",
        arguments: {},
        limits: { runtimeMode: "auto", interactionMode: "default" },
        success: Schema.Struct({ ok: Schema.Boolean }),
      });
      expect(result).toEqual({ ok: true });
      expect(new Set(posted)).toEqual(new Set(["http://link/card-vps/mcp"]));
    }).pipe(
      Effect.scoped,
      Effect.provide(
        Layer.mock(ServerEnvironment.ServerEnvironment)({
          getDescriptor: Effect.succeed(descriptorOf("env-here", "Here")),
        }),
      ),
    ),
  );
});

it.live("probes only selected cards and never sends a bare machine token for an app", () =>
  Effect.gen(function* () {
    const folder = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-app-link-"));
    const path = NodePath.join(folder, "link.sock");
    const touched = new Set<string>();
    const authorization: string[] = [];
    let compatible = true;
    let pairings = 0;
    let rejection = 401;
    const server = NodeHttp.createServer((req, res) => {
      const url = req.url!;
      touched.add(url.split("/")[1]!);
      req.resume();
      res.setHeader("Content-Type", "application/json");
      if (url.endsWith("/environment"))
        return res.end(
          JSON.stringify(descriptorOf("env-work", "Work", { kitshnMcpDelegation: compatible })),
        );
      if (url.endsWith("/pairing-credential"))
        return res.end(
          JSON.stringify({
            id: "pair",
            credential: "temporary",
            expiresAt: "2030-01-01T00:00:00.000Z",
          }),
        );
      if (url.endsWith("/oauth/token"))
        return res.end(
          JSON.stringify({
            access_token: "machine.token" + ++pairings,
            issued_token_type: AuthAccessTokenType,
            token_type: "Bearer",
            expires_in: 300,
            scope: "orchestration:read",
          }),
        );
      authorization.push(req.headers.authorization ?? "");
      if (rejection) {
        res.statusCode = rejection;
        rejection = 0;
        return res.end("{}");
      }
      res.setHeader("mcp-session-id", "test-session");
      return res.end(
        JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          result: { content: [{ type: "text", text: '{"ok":true}' }] },
        }),
      );
    });
    yield* Effect.acquireRelease(
      Effect.callback<void>((resume) => {
        server.listen(path, () => resume(Effect.void));
      }),
      () =>
        Effect.sync(() => {
          server.close();
          NodeFS.rmSync(folder, { recursive: true, force: true });
        }),
    );
    const services = yield* Layer.build(
      layer.pipe(
        Layer.provide(
          Layer.mergeAll(
            Layer.mock(KitshnProvider.KitshnProvider)({
              state: Stream.make({
                machineId: "vps",
                appCardId: "card-vps",
                cardError: null,
                settings: null,
                sharedSettings: null,
                peers: [peer("work"), peer("hidden")],
              }),
              linkSocket: Effect.succeed(path),
              settled: Effect.void,
            }),
            Layer.mock(KitshnGrants.KitshnGrants)({
              machine: Effect.succeed({ id: "vps", name: "VPS" }),
              trustsPeerOrigin: () => false,
              peerOrigins: () => [],
            }),
            Layer.mock(ServerEnvironment.ServerEnvironment)({
              getDescriptor: Effect.succeed(descriptorOf("vps", "VPS")),
            }),
          ),
        ),
      ),
    );
    const links = Context.get(services, PeerLinks.PeerLinks);
    const client = Context.get(services, PeerMcpClient.PeerMcpClient);
    const identity = {
      entryPlaceId: "vps",
      memberId: "member",
      connectionId: "app",
      op: "t3.mcp.read_only",
    };
    const destination = { ...identity, cardId: "card-work", placeId: "work" };
    let live = true;
    const app: McpInvocationContext.McpInvocationScope = {
      environmentId: EnvironmentId.make("vps"),
      requestNamespace: "client:app",
      issuedAt: 0,
      thread: undefined,
      capabilities: new Set(["orchestration"]),
      client: {
        label: "app",
        sessionId: "session",
        access: "read-only",
        delegation: {
          identity,
          local: false,
          access: "read-only",
          targets: [{ ...destination, level: "view", endsAt: null }],
          current: Effect.sync(() => live),
          awaitLoss: Effect.never,
        },
      },
    };
    yield* Effect.gen(function* () {
      compatible = false;
      expect(yield* links.list).toEqual([]);
      compatible = true;
      expect(yield* links.list).toMatchObject([{ environmentId: "env-work", access: "read-only" }]);
      const call = client.call({
        environmentId: EnvironmentId.make("env-work"),
        tool: "t3_thread_list",
        arguments: {},
        limits: { runtimeMode: "approval-required", interactionMode: "default" },
        success: Schema.Struct({ ok: Schema.Boolean }),
      });
      expect(yield* call).toEqual({ ok: true });
      expect([...touched]).toEqual(["card-work"]);
      expect(pairings).toBe(2);
      expect(authorization).toHaveLength(4);
      for (const [index, header] of authorization.entries()) {
        expect(header.startsWith("Bearer " + FORWARD_PREFIX)).toBe(true);
        expect(header.endsWith(index === 0 ? ".machine.token1" : ".machine.token2")).toBe(true);
        const encoded = header.slice(
          ("Bearer " + FORWARD_PREFIX).length,
          -".machine.token1".length,
        );
        expect(decodeForwarded(base64UrlDecodeUtf8(encoded))).toMatchObject({ value: destination });
      }
      rejection = 403;
      expect(yield* Effect.flip(call)).toBeDefined();
      expect(pairings).toBe(2);
      expect(yield* call).toEqual({ ok: true });
      expect(pairings).toBe(2);
      live = false;
      expect(yield* links.list).toEqual([]);
      expect(yield* Effect.flip(links.resolve(EnvironmentId.make("env-work")))).toMatchObject({
        reason: "unknown_link",
      });
    }).pipe(Effect.provideService(McpInvocationContext.McpInvocationContext, app));
  }).pipe(Effect.scoped),
);

const sessionHost: KitshnConnection.Peer = {
  cardId: "other",
  machineId: "other",
  address: "other.example.com",
  capabilities: [],
};
const t3Card: KitshnConnection.Peer = {
  cardId: "card-work",
  machineId: "work",
  address: "t3-work.example.com",
  capabilities: ["external:t3"],
  level: "control",
};

// A delegated task on another machine fails for good on `invalid_request` and waits on any other
// code. A look that finds no link reads the list three times; null means that the daemon is gone.
it.effect.each([
  ["the daemon is gone", [null], "orchestration_error"],
  ["the daemon has no list from kitshn yet", [[]], "orchestration_error"],
  [
    "the daemon goes away before the last read",
    [[sessionHost], [sessionHost], null],
    "orchestration_error",
  ],
  ["the list comes back before the last read", [null, null, [sessionHost]], "orchestration_error"],
  [
    "the machine comes back before the last read",
    [[sessionHost], [sessionHost], [sessionHost, t3Card]],
    "orchestration_error",
  ],
  ["kitshn names no T3 card there", [[sessionHost]], "invalid_request"],
] as const)("knows a lost link from an unknown one: %s", ([, lists, code]) =>
  Effect.gen(function* () {
    let reads = 0;
    const list = () => lists[Math.min(reads, lists.length - 1)] ?? null;
    const services = yield* Layer.build(
      layer.pipe(
        Layer.provide(
          Layer.mergeAll(
            Layer.mock(KitshnProvider.KitshnProvider)({
              state: Stream.suspend(() =>
                Stream.make({
                  machineId: "vps",
                  appCardId: "card-vps",
                  cardError: null,
                  settings: null,
                  sharedSettings: null,
                  peers: list() ?? [sessionHost],
                }),
              ),
              settled: Effect.void,
              // Read after `state`, so it ends one read of the list.
              linkSocket: Effect.sync(() => {
                const socket = list() === null ? null : "/gone/link.sock";
                reads++;
                return socket;
              }),
            }),
            Layer.mock(KitshnGrants.KitshnGrants)({
              trustsPeerOrigin: () => false,
              peerOrigins: () => [],
            }),
            Layer.mock(ServerEnvironment.ServerEnvironment)({
              getDescriptor: Effect.succeed(descriptorOf("vps", "VPS")),
            }),
          ),
        ),
      ),
    );
    const call = Context.get(services, PeerMcpClient.PeerMcpClient).call({
      environmentId: EnvironmentId.make("env-work"),
      tool: "t3_thread_wait",
      arguments: {},
      limits: { runtimeMode: "auto", interactionMode: "default" },
      success: Schema.Struct({}),
    });
    expect(yield* Effect.flip(call)).toMatchObject({ code });
    expect(reads).toBe(3);
  }).pipe(Effect.scoped),
);

const PeerLinkApi = HttpApi.make(EnvironmentHttpApi.identifier)
  .add(EnvironmentHttpApi.groups.peerLink)
  .annotateMerge(EnvironmentHttpApi.annotations);

/** The header the stand-in daemon sets for the machine it forwards for. */
const VISITOR_HEADER = "x-test-kitshn-machine";

it.live("the thread move upload, the thread relay and the client pairing reach a kitshn link", () =>
  Effect.gen(function* () {
    // The other machine: its own auth, the link routes, and kitshn grants for machine `vps`.
    let level: string | undefined = "admin";
    const theirGrants = Layer.mock(KitshnGrants.KitshnGrants)({
      trustsPeerOrigin: () => false,
      peerOrigins: () => [],
      visitor: (request) =>
        Effect.succeed(
          request.headers[VISITOR_HEADER] === "vps"
            ? {
                _tag: "visitor" as const,
                visitor: {
                  key: "vps",
                  headers: {},
                  subject: { type: "machine" as const, id: "vps", name: "VPS" },
                  levels: level === undefined ? {} : { app: level },
                  exec: false,
                  until: Number.MAX_SAFE_INTEGER,
                },
              }
            : { _tag: "anonymous" as const },
        ),
    });
    const authContext = yield* Layer.build(layerEnvironmentAuth("t3-kitshn-link-them-"));
    const serverContext = yield* Layer.build(NodeHttpServer.layerTest);
    const theirAuth = Context.get(authContext, EnvironmentAuth.EnvironmentAuth);
    yield* HttpRouter.serve(
      Layer.mergeAll(
        LinkThreadHttp.layer,
        HttpApiBuilder.layer(PeerLinkApi).pipe(
          Layer.provide(PeerHttp.layer.pipe(Layer.provide(PeerClientPairing.layerIssuer))),
          Layer.provide(AuthHttp.layerAuthenticatedAuth),
        ),
      ),
      { disableListenLog: true, disableLogger: true },
    ).pipe(
      Layer.provide(
        Layer.mergeAll(
          Layer.mock(ThreadManagement.ThreadManagementService)({
            getThreadShell: () => Effect.succeed(null),
          }),
          // Only the stream route reads it.
          Layer.mock(OrchestrationEventStore.OrchestrationEventStore)({
            eventLogId: "machine-peers-test",
            holdsCursor: () => true,
          }),
        ),
      ),
      Layer.provide(theirGrants),
      Layer.provide(Layer.succeedContext(authContext)),
      Layer.provide(Layer.succeedContext(serverContext)),
      Layer.build,
    );
    const { address } = Context.get(serverContext, HttpServer.HttpServer);
    if (address._tag === "UnixPathAddress") return yield* Effect.die("expected TCP");
    const { token: machineToken } = yield* theirAuth.issueSession({
      subject: machineSessionSubject(MachineId.make("vps")),
      scopes: appLevelScopes("admin"),
      label: "VPS",
    });

    // The kitshn daemon here: forwards `/card-work/...` to that machine as machine `vps`.
    const folder = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-kitshn-link-"));
    const socketPath = NodePath.join(folder, "link.sock");
    const forwarded: Array<{
      path: string;
      status: number;
      authorization: string;
      contentType: string;
      body: Buffer;
    }> = [];
    const daemon = NodeHttp.createServer((request, response) => {
      const url = request.url!;
      const chunks: Buffer[] = [];
      request.on("data", (chunk: Buffer) => chunks.push(chunk));
      request.on("end", () => {
        const json = (body: unknown) => {
          response.setHeader("Content-Type", "application/json");
          response.end(JSON.stringify(body));
        };
        if (url.endsWith("/.well-known/t3/environment"))
          return json(
            descriptorOf("env-work", "Work", {
              linkThreadStream: true,
              linkClientPairing: true,
            }),
          );
        if (url.endsWith("/pairing-credential"))
          return json({ id: "pair", credential: "code", expiresAt: "2030-01-01T00:00:00.000Z" });
        if (url.endsWith("/oauth/token"))
          return json({
            access_token: machineToken,
            issued_token_type: AuthAccessTokenType,
            token_type: "Bearer",
            expires_in: 300,
            scope: "orchestration:read",
          });
        const body = Buffer.concat(chunks);
        const record = (status: number) =>
          forwarded.push({
            path: url.split("?")[0]!,
            status,
            authorization: request.headers.authorization ?? "",
            contentType: request.headers["content-type"] ?? "",
            body,
          });
        // The signed upload route reads only the token in its path; it is not served here.
        if (url.startsWith("/card-work/api/attachments/upload/")) {
          record(204);
          response.statusCode = 204;
          return response.end();
        }
        const onward = NodeHttp.request(
          {
            host: "127.0.0.1",
            port: address.port,
            method: request.method,
            path: url.slice("/card-work".length),
            headers: {
              ...request.headers,
              host: `127.0.0.1:${address.port}`,
              [VISITOR_HEADER]: "vps",
            },
          },
          (answer) => {
            record(answer.statusCode ?? 0);
            response.writeHead(answer.statusCode ?? 502, answer.headers);
            answer.pipe(response);
          },
        );
        onward.end(body);
      });
    });
    yield* Effect.acquireRelease(
      Effect.callback<void>((resume) => {
        daemon.listen(socketPath, () => resume(Effect.void));
      }),
      () =>
        Effect.sync(() => {
          daemon.close();
          NodeFS.rmSync(folder, { recursive: true, force: true });
        }),
    );

    // This machine: its kitshn links and the services that use them, with no ambient
    // HttpClient, so a caller that asks for one instead of the link's fails to build.
    const services = yield* Layer.build(
      Layer.mergeAll(PeerThreadRelay.layer, PeerClientPairing.layer).pipe(
        Layer.provideMerge(layer),
        Layer.provide(
          Layer.mergeAll(
            Layer.mock(KitshnProvider.KitshnProvider)({
              state: Stream.make({
                machineId: "vps",
                appCardId: "card-vps",
                cardError: null,
                settings: null,
                sharedSettings: null,
                peers: [
                  {
                    cardId: "card-work",
                    machineId: "work",
                    address: "t3-work.example.com",
                    capabilities: ["external:t3"],
                    level: "control",
                  },
                ],
              }),
              linkSocket: Effect.succeed(socketPath),
              settled: Effect.void,
            }),
            Layer.mock(KitshnGrants.KitshnGrants)({
              machine: Effect.succeed({ id: "vps", name: "VPS" }),
              trustsPeerOrigin: () => false,
              peerOrigins: () => [],
            }),
            Layer.mock(ServerEnvironment.ServerEnvironment)({
              getDescriptor: Effect.succeed(descriptorOf("vps", "VPS")),
            }),
            Layer.mock(EnvironmentAuth.EnvironmentAuth)({
              listClientSessions: () => Effect.succeed([]),
            }),
          ),
        ),
      ),
    );
    const environmentId = EnvironmentId.make("env-work");
    const links = Context.get(services, PeerLinks.PeerLinks);
    const relay = Context.get(services, PeerThreadRelay.PeerThreadRelay);
    const readItem = relay.item({
      environmentId,
      threadId: ThreadId.make("thread-1"),
      itemId: TurnItemId.make("item-1"),
    });

    // Clients get the machine's own address; only this server reaches the socket address.
    expect(yield* links.list).toMatchObject([
      { environmentId, urls: ["https://t3-work.example.com"] },
    ]);

    // The upload of a thread move, as `ThreadHandoff.upload` sends it.
    const resolved = yield* links.resolve(environmentId);
    const bundle = new Uint8Array([7, 8, 9]);
    const uploaded = yield* sendBundle(
      resolved,
      "/api/attachments/upload/signed",
      bundle,
      "application/x-git-bundle",
    );
    expect(uploaded.status).toBe(204);
    expect(forwarded.at(-1)).toEqual({
      path: "/card-work/api/attachments/upload/signed",
      status: 204,
      authorization: `Bearer ${machineToken}`,
      contentType: "application/x-git-bundle",
      body: Buffer.from(bundle),
    });

    // The thread route admits the machine's kitshn session: the thread is simply not there.
    expect((yield* Effect.flip(readItem)).reason).toBe("thread_not_found");
    expect(forwarded.at(-1)).toMatchObject({
      path: `/card-work${PEER_LINK_THREAD_ITEM_ROUTE}`,
      status: 404,
    });

    // MM-922: a kitshn session never mints a pairing that outlives its grant.
    expect(
      yield* Context.get(services, PeerClientPairing.PeerClientPairing).request(
        { environmentId },
        { sessionId: AuthSessionId.make("phone"), scopes: AuthStandardClientScopes },
      ),
    ).toEqual({
      type: "unsupported",
      reason: "refused",
      environmentId,
      label: "t3-work.example.com",
      urls: ["https://t3-work.example.com"],
    });
    expect(forwarded.at(-1)).toMatchObject({
      path: "/card-work/api/peer-link/client-pairing",
      status: 403,
    });
    expect(yield* theirAuth.listPairingLinks()).toEqual([]);

    // A forwarded app token is not the machine's session, even from the machine.
    const direct = (headers: Record<string, string>) =>
      Context.get(serverContext, HttpClient.HttpClient)
        .execute(
          HttpClientRequest.get(`${PEER_LINK_THREAD_ITEM_ROUTE}?thread=t&item=i`, { headers }),
        )
        .pipe(Effect.map((response) => response.status));
    const asMachine = (authorization: string) => direct({ authorization, [VISITOR_HEADER]: "vps" });
    expect(yield* asMachine(`Bearer ${machineToken}`)).toBe(404);
    expect(yield* asMachine(`Bearer ${FORWARD_PREFIX}e30.${machineToken}`)).toBe(401);
    // Without the machine's kitshn visit, its session is not a link's.
    expect(yield* direct({ authorization: `Bearer ${machineToken}` })).toBe(401);

    // A grant the machine lost: the route turns its session away.
    level = undefined;
    expect(yield* asMachine(`Bearer ${machineToken}`)).toBe(401);
    expect((yield* Effect.flip(readItem)).reason).not.toBe("thread_not_found");
  }).pipe(Effect.scoped),
);
