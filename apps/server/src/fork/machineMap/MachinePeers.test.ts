// A real Unix socket stands in for the kitshn link proxy.
// oxlint-disable effecttsgo/node-builtin-import -- tests use real temporary files.
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import {
  AuthAccessTokenType,
  AuthSessionId,
  AuthStandardClientScopes,
  EnvironmentId,
  MachineId,
  PEER_LINK_THREAD_ITEM_ROUTE,
  PeerLinkError,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts";
import { describe, expect, it } from "@effect/vitest";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as HttpBody from "effect/http/HttpBody";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import * as EnvironmentAuth from "../../auth/EnvironmentAuth.ts";
import * as ServerEnvironment from "../../environment/ServerEnvironment.ts";
import * as PeerClientPairing from "../../peer/PeerClientPairing.ts";
import * as PeerLinks from "../../peer/PeerLinks.ts";
import { descriptorOf } from "../../peer/PeerLinks.testkit.ts";
import * as PeerMcpClient from "../../peer/PeerMcpClient.ts";
import * as PeerThreadRelay from "../../peer/PeerThreadRelay.ts";
import * as KitshnProvider from "../kitshn/KitshnProvider.ts";
import * as KitshnGrants from "../kitshn/KitshnGrants.ts";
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
      linkTargets([{ ...peer("vps"), machineName: "  Cargo\nserver  " }, peer("nas", "view")]),
    ).toEqual([
      {
        machine: { id: "vps", name: "Cargo server" },
        origin: "http://link/card-vps",
        access: "full-access",
      },
      {
        machine: { id: "nas", name: "t3-nas.example.com" },
        origin: "http://link/card-nas",
        access: "read-only",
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

// The thread move's upload, the thread relay and the client pairing once sent `http://link/...`
// through the ambient client, which looks `link` up in DNS.
it.live("sends the upload, the thread relay and the client pairing over the link socket", () =>
  Effect.gen(function* () {
    const folder = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-link-requests-"));
    const socketPath = NodePath.join(folder, "link.sock");
    const received: Array<{ path: string; authorization: string; bytes: number }> = [];
    const server = NodeHttp.createServer((request, response) => {
      const url = request.url!;
      const chunks: Buffer[] = [];
      request.on("data", (chunk: Buffer) => chunks.push(chunk));
      request.on("end", () => {
        const json = (status: number, body: unknown) => {
          response.statusCode = status;
          response.setHeader("Content-Type", "application/json");
          response.end(JSON.stringify(body));
        };
        if (url.endsWith("/environment"))
          return json(
            200,
            descriptorOf("env-work", "Work", { linkThreadStream: true, linkClientPairing: true }),
          );
        if (url.endsWith("/pairing-credential"))
          return json(200, {
            id: "pair",
            credential: "temporary",
            expiresAt: "2030-01-01T00:00:00.000Z",
          });
        if (url.endsWith("/oauth/token"))
          return json(200, {
            access_token: "machine.token",
            issued_token_type: AuthAccessTokenType,
            token_type: "Bearer",
            expires_in: 300,
            scope: "orchestration:read",
          });
        received.push({
          path: url.split("?")[0]!,
          authorization: request.headers.authorization ?? "",
          bytes: Buffer.concat(chunks).length,
        });
        if (url.startsWith("/card-work/api/attachments/upload/")) {
          response.statusCode = 204;
          return response.end();
        }
        if (url.startsWith("/card-work" + PEER_LINK_THREAD_ITEM_ROUTE))
          return json(404, { error: "thread_not_found" });
        if (url === "/card-work/api/peer-link/client-pairing")
          return json(200, { credential: "client-code", expiresAt: "2030-01-01T00:00:00.000Z" });
        return json(500, {});
      });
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
    // No ambient HttpClient: a caller that asks for one instead of the link's fails to build.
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
                peers: [peer("work")],
              }),
              linkSocket: Effect.succeed(socketPath),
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

    // The thread move uploads its bundle this way.
    const resolved = yield* Context.get(services, PeerLinks.PeerLinks).resolve(environmentId);
    const uploaded = yield* resolved.httpClient.execute(
      HttpClientRequest.post(`${resolved.url}/api/attachments/upload/signed`).pipe(
        HttpClientRequest.setHeader("authorization", `Bearer ${resolved.token}`),
        HttpClientRequest.setBody(
          HttpBody.uint8Array(new Uint8Array([1, 2, 3]), "application/x-git-bundle"),
        ),
      ),
    );
    expect(uploaded.status).toBe(204);

    const relayed = yield* Effect.flip(
      Context.get(services, PeerThreadRelay.PeerThreadRelay).item({
        environmentId,
        threadId: ThreadId.make("thread-1"),
        itemId: TurnItemId.make("item-1"),
      }),
    );
    expect(relayed.reason).toBe("thread_not_found");

    expect(
      yield* Context.get(services, PeerClientPairing.PeerClientPairing).request(
        { environmentId },
        { sessionId: AuthSessionId.make("phone"), scopes: AuthStandardClientScopes },
      ),
    ).toMatchObject({ type: "credential", credential: "client-code" });

    expect(received).toEqual([
      {
        path: "/card-work/api/attachments/upload/signed",
        authorization: "Bearer machine.token",
        bytes: 3,
      },
      {
        path: "/card-work" + PEER_LINK_THREAD_ITEM_ROUTE,
        authorization: "Bearer machine.token",
        bytes: 0,
      },
      {
        path: "/card-work/api/peer-link/client-pairing",
        authorization: "Bearer machine.token",
        bytes: expect.any(Number),
      },
    ]);
  }).pipe(Effect.scoped),
);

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
