// A real Unix socket stands in for the kitshn link proxy.
// oxlint-disable effecttsgo/node-builtin-import -- tests use real temporary files.
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { EnvironmentId, MachineId, PeerLinkError } from "@t3tools/contracts";
import { describe, expect, it } from "@effect/vitest";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import * as ServerEnvironment from "../../environment/ServerEnvironment.ts";
import * as PeerLinks from "../../peer/PeerLinks.ts";
import { descriptorOf } from "../../peer/PeerLinks.testkit.ts";
import * as PeerMcpClient from "../../peer/PeerMcpClient.ts";
import { machineOfRequestNamespace, machineRequestNamespace } from "./machineAccess.ts";
import {
  KitshnAuditName,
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
