import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  AuthStandardClientScopes,
  type AuthCreatePairingCredentialInput,
  EnvironmentHttpApi,
  EnvironmentId,
  MCP_PEER_LINK_SOFTWARE_ID,
  ThreadId,
} from "@t3tools/contracts";
import { expect, it } from "@effect/vitest";
import * as Clock from "effect/Clock";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as TestClock from "effect/testing/TestClock";
import * as Redacted from "effect/Redacted";
import * as Layer from "effect/Layer";
import * as Etag from "effect/http/Etag";
import * as HttpPlatform from "effect/http/HttpPlatform";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpApi from "effect/http-api/HttpApi";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import * as Schema from "effect/Schema";

import * as KitshnConnection from "../fork/kitshn/KitshnConnection.ts";
import * as KitshnMcp from "../fork/kitshn/KitshnMcp.ts";
import { TEST_REGISTERED } from "../fork/kitshn/KitshnConnection.testkit.ts";
import * as ServerConfig from "../config.ts";
import { makeDpopKey } from "./dpop.testkit.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as ServerHttp from "../http.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as Sqlite from "../persistence/Sqlite.ts";
import * as EnvironmentAuth from "./EnvironmentAuth.ts";
import * as McpOAuth from "./McpOAuth.ts";
import * as McpOAuthHttp from "./mcpOAuthHttp.ts";
import * as ServerSecretStore from "./ServerSecretStore.ts";
import * as AuthHttp from "./http.ts";
import * as McpHttpServer from "../mcp/McpHttpServer.ts";
import * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";

class AuthTestApi extends HttpApi.make("environment")
  .add(EnvironmentHttpApi.groups.auth)
  .add(EnvironmentHttpApi.groups.mcpOAuth) {}

const layerConfig = ServerConfig.layerTest(process.cwd(), { prefix: "t3-mcp-oauth-test-" });
const layerEnvironmentAuth = EnvironmentAuth.layer.pipe(
  Layer.provide(ManagedPolicy.layerTest()),
  Layer.provide(Sqlite.layerMemory),
  Layer.provideMerge(ServerSecretStore.layer),
  Layer.provideMerge(ServerEnvironment.layerIdentity),
  Layer.provide(layerConfig),
);
const notLinked: McpOAuthHttp.McpOAuthCloudLinkState = {
  linked: false,
};

const makeLayerRoutes = (
  capture: (auth: EnvironmentAuth.EnvironmentAuth["Service"]) => void,
  linkState: McpOAuthHttp.McpOAuthCloudLinkState,
  plugin?: {
    connection: KitshnConnection.KitshnConnection["Service"];
    capture: (apps: KitshnMcp.KitshnMcp["Service"]) => void;
  },
) =>
  Layer.mergeAll(
    Layer.effectDiscard(
      KitshnMcp.KitshnMcp.pipe(Effect.tap((apps) => Effect.sync(() => plugin?.capture(apps)))),
    ),
    Layer.effectDiscard(
      EnvironmentAuth.EnvironmentAuth.pipe(Effect.tap((auth) => Effect.sync(() => capture(auth)))),
    ),
    HttpApiBuilder.layer(AuthTestApi).pipe(
      Layer.provide(AuthHttp.layer),
      Layer.provide(
        McpOAuthHttp.layerWithLinkState(() => Effect.succeed(linkState)).pipe(
          Layer.provide(McpOAuth.layer),
          Layer.provide(ServerSettings.layerTest()),
        ),
      ),
      Layer.provide(AuthHttp.layerAuthenticatedAuth),
      Layer.provide(ServerHttp.layerApiBodyLimit),
    ),
  ).pipe(
    Layer.provide(KitshnMcp.layer),
    Layer.provide(
      plugin
        ? Layer.succeed(KitshnConnection.KitshnConnection, plugin.connection)
        : KitshnConnection.layer,
    ),
    Layer.provideMerge(layerEnvironmentAuth),
    Layer.provide(layerConfig),
    Layer.provideMerge(
      HttpPlatform.layer.pipe(
        Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
        Layer.provideMerge(Etag.layerWeak),
      ),
    ),
  );

const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const ORIGIN = "https://box.example.ts.net";
const REDIRECT = "http://localhost/callback";
const verifier = "a".repeat(43) + "-verifier-for-tests";
const challenge = "DeB41nTVkPwpbbYecrnqtVq7VXLezustdHAK4SWt13c";

const at = (path: string, init?: RequestInit) =>
  new Request(`http://127.0.0.1${path}`, {
    ...init,
    headers: { host: "box.example.ts.net", "x-forwarded-proto": "https", ...init?.headers },
  });
const form = (body: Record<string, string>) => ({
  method: "POST",
  headers: { "content-type": "application/x-www-form-urlencoded" },
  body: new URLSearchParams(body).toString(),
});

type Handler = (request: Request) => Effect.Effect<Response>;

const withRoutes = <A, E>(
  use: (handler: Handler, auth: EnvironmentAuth.EnvironmentAuth["Service"]) => Effect.Effect<A, E>,
  linkState = notLinked,
  plugin?: Parameters<typeof makeLayerRoutes>[2],
) =>
  Effect.gen(function* () {
    const clock = yield* Clock.Clock;
    let routerAuth: EnvironmentAuth.EnvironmentAuth["Service"] | undefined;
    const layerRoutes = makeLayerRoutes(
      (auth) => {
        routerAuth = auth;
      },
      linkState,
      plugin,
    ).pipe(Layer.provideMerge(Layer.succeed(Clock.Clock, clock)));
    return yield* Effect.acquireUseRelease(
      Effect.sync(() => HttpRouter.toWebHandler(layerRoutes, { disableLogger: true })),
      (web) =>
        Effect.gen(function* () {
          const handler: Handler = (request) => Effect.promise(() => web.handler(request));
          yield* handler(at("/.well-known/oauth-authorization-server"));
          return yield* use(handler, routerAuth!);
        }),
      (web) => Effect.promise(() => web.dispose()),
    );
  });

const json = <A>(response: Response) => Effect.promise(() => response.json() as Promise<A>);

/** `credential` is a browser cookie, `Bearer <token>`, or the headers of a DPoP request. */
const postJson = (path: string, body: unknown, credential?: string | Record<string, string>) =>
  at(path, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(credential === undefined
        ? {}
        : typeof credential !== "string"
          ? credential
          : credential.startsWith("Bearer ")
            ? { authorization: credential }
            : { cookie: credential }),
    },
    body: encodeJson(body),
  });

const decide = (
  handler: Handler,
  authorization: Record<string, string>,
  decision: Record<string, string>,
  cookie?: string | Record<string, string>,
) =>
  handler(postJson("/oauth/mcp/decision", { authorization, decision }, cookie)).pipe(
    Effect.flatMap((response) =>
      json<{ redirectTo?: string; message?: string }>(response).pipe(
        Effect.map((payload) => ({ status: response.status, ...payload })),
      ),
    ),
  );

const register = (handler: Handler, redirect = REDIRECT) =>
  handler(
    at("/oauth/mcp/register", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: encodeJson({
        client_name: "Claude Code",
        redirect_uris: [redirect],
        grant_types: ["authorization_code", "refresh_token"],
        token_endpoint_auth_method: "none",
      }),
    }),
  );

const registeredClientId = (handler: Handler) =>
  register(handler).pipe(
    Effect.flatMap((response) => json<{ client_id: string }>(response)),
    Effect.map((body) => body.client_id),
  );

const authorizeParams = (clientId: string, redirect = "http://localhost:51234/callback") => ({
  response_type: "code",
  client_id: clientId,
  redirect_uri: redirect,
  code_challenge: challenge,
  code_challenge_method: "S256",
  state: "state-1",
  resource: `${ORIGIN}/mcp`,
});

it.effect("derives discovery metadata from the origin the client reached", () =>
  withRoutes((handler) =>
    Effect.gen(function* () {
      const resource = yield* handler(at("/.well-known/oauth-protected-resource/mcp"));
      expect(yield* json<unknown>(resource)).toMatchObject({
        resource: `${ORIGIN}/mcp`,
        authorization_servers: [ORIGIN],
      });
      const server = yield* json<unknown>(
        yield* handler(at("/.well-known/oauth-authorization-server")),
      );
      expect(server).toMatchObject({
        issuer: ORIGIN,
        authorization_endpoint: `${ORIGIN}/oauth/mcp/authorize`,
        token_endpoint: `${ORIGIN}/oauth/mcp/token`,
        registration_endpoint: `${ORIGIN}/oauth/mcp/register`,
        revocation_endpoint: `${ORIGIN}/oauth/mcp/revoke`,
        code_challenge_methods_supported: ["S256"],
      });
    }),
  ),
);

it.effect("answers 413 to a body over the API limit", () =>
  withRoutes((handler) =>
    Effect.gen(function* () {
      const body = "x".repeat(ServerHttp.API_MAX_BODY_BYTES + 1);
      for (const [path, contentType] of [
        ["/api/auth/browser-session", "application/json"],
        ["/oauth/token", "application/x-www-form-urlencoded"],
        ["/oauth/mcp/register", "application/json"],
      ]) {
        const init = { method: "POST", headers: { "content-type": contentType! } };
        expect((yield* handler(at(path!, { ...init, body }))).status, path).toBe(413);
        // A chunked body declares no length, so the reader itself has to stop.
        const chunked = new Blob([body]).stream();
        const streamed = at(path!, { ...init, body: chunked, duplex: "half" } as RequestInit);
        expect((yield* handler(streamed)).status, `${path} chunked`).toBe(413);
      }
    }),
  ),
);

it.effect("registers loopback and https clients and never redirects for an unverified client", () =>
  withRoutes((handler) =>
    Effect.gen(function* () {
      for (const refused of [
        "http://bot.example/callback",
        "https://user:pass@bot.example/callback",
        "https://bot.example/callback#",
        "http://localhost/callback#",
        "javascript:alert(1)",
      ]) {
        const response = yield* register(handler, refused);
        expect(response.status).toBe(400);
        expect(yield* json<unknown>(response)).toMatchObject({ error: "invalid_redirect_uri" });
      }
      // JSON escaping can inflate the signed client_id past what an authorize URL can carry.
      const oversized = yield* handler(
        at("/oauth/mcp/register", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: encodeJson({
            redirect_uris: Array.from(
              { length: 10 },
              (_, index) => `https://bot.example/${index}/${'"'.repeat(480)}`,
            ),
          }),
        }),
      );
      expect(oversized.status).toBe(400);
      const fiveLongCallbacks = yield* handler(
        at("/oauth/mcp/register", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: encodeJson({
            client_name: "A".repeat(100),
            redirect_uris: Array.from(
              { length: 5 },
              (_, index) => `https://a.co/${index}/${"界".repeat(497)}`,
            ),
          }),
        }),
      );
      expect(fiveLongCallbacks.status).toBe(201);

      for (const malformed of [
        { client_name: 42, redirect_uris: [REDIRECT] },
        { redirect_uris: REDIRECT },
      ]) {
        const response = yield* handler(postJson("/oauth/mcp/register", malformed));
        expect(response.status).toBe(400);
        expect(response.headers.get("content-type")).toMatch(/^application\/json/);
        expect(yield* json<{ error: string }>(response)).toMatchObject({
          error: expect.stringMatching(/^invalid_(client_metadata|redirect_uri)$/),
        });
      }

      const registered = yield* register(handler);
      expect(registered.status).toBe(201);
      const { client_id: clientId } = (yield* json<unknown>(registered)) as { client_id: string };

      const forged = yield* handler(
        at(
          `/oauth/mcp/authorize?${new URLSearchParams(authorizeParams(`${clientId.split(".")[0]}.forged`))}`,
        ),
      );
      expect(forged.status).toBe(400);
      expect(forged.headers.get("location")).toBeNull();

      const unregistered = yield* handler(
        at(
          `/oauth/mcp/authorize?${new URLSearchParams(
            authorizeParams(clientId, "http://localhost:51234/elsewhere"),
          )}`,
        ),
      );
      expect(unregistered.status).toBe(400);
      expect(unregistered.headers.get("location")).toBeNull();

      for (const resource of [`${ORIGIN}/mcp#section`, `${ORIGIN}/mcp#`]) {
        const wrongTarget = yield* handler(
          at(
            `/oauth/mcp/authorize?${new URLSearchParams({ ...authorizeParams(clientId), resource })}`,
          ),
        );
        expect(wrongTarget.status).toBe(302);
        const location = new URL(wrongTarget.headers.get("location")!, ORIGIN);
        expect(location.searchParams.get("error"), resource).toBe("invalid_target");
      }

      const query = new URLSearchParams(authorizeParams(clientId)).toString();
      const handoff = yield* handler(at(`/oauth/mcp/authorize?${query}`));
      expect(handoff.status).toBe(302);
      expect(handoff.headers.get("location")).toBe(`/connect-agent?${query}`);
      const standalone = yield* handler(
        at(`/oauth/mcp/authorize?${query}`, { headers: { "cf-access-jwt-assertion": "outside" } }),
      );
      expect(standalone.headers.get("location")).toBe(`/connect-agent?${query}`);
      const unsupported = yield* handler(
        at("/oauth/mcp/token", form({ grant_type: "refresh_token", refresh_token: "unknown" })),
      );
      expect(yield* json<unknown>(unsupported)).toMatchObject({ error: "unsupported_grant_type" });
      const details = yield* handler(
        postJson("/oauth/mcp/approval", authorizeParams(clientId)),
      ).pipe(Effect.flatMap(json<Record<string, unknown>>));
      expect(details).toEqual({
        clientName: "Claude Code",
        redirectHost: "localhost:51234",
        environmentHost: "box.example.ts.net",
      });

      const forgedDetails = yield* handler(
        postJson("/oauth/mcp/approval", authorizeParams(`${clientId.split(".")[0]}.forged`)),
      );
      expect(forgedDetails.status).toBe(400);
      expect(yield* json<Record<string, unknown>>(forgedDetails)).not.toHaveProperty("redirectTo");
    }),
  ),
);

it.effect("signs in with a pairing code and issues a token only /mcp accepts", () =>
  withRoutes((handler, auth) =>
    Effect.gen(function* () {
      const clientId = yield* registeredClientId(handler);
      const pairing = yield* auth.issuePairingCredential();
      const params = authorizeParams(clientId);

      const wrongCode = yield* decide(handler, params, {
        _tag: "pairing-code",
        access: "auto",
        code: "nope",
      });
      expect(wrongCode.status).toBe(400);
      expect(wrongCode.message).toContain("unknown, expired, or already used");

      const approved = yield* decide(handler, params, {
        _tag: "pairing-code",
        access: "auto",
        code: pairing.credential,
      });
      expect(approved.status).toBe(200);
      const callback = new URL(approved.redirectTo!);
      expect(callback.origin).toBe("http://localhost:51234");
      expect(callback.searchParams.get("state")).toBe("state-1");
      expect(callback.searchParams.get("iss")).toBe(ORIGIN);
      const code = callback.searchParams.get("code")!;

      const exchange = (codeVerifier: string) =>
        handler(
          at(
            "/oauth/mcp/token",
            form({
              grant_type: "authorization_code",
              code,
              redirect_uri: params.redirect_uri,
              client_id: clientId,
              code_verifier: codeVerifier,
              resource: `${ORIGIN}/mcp`,
            }),
          ),
        );
      const tokenResponse = yield* exchange(verifier);
      expect(tokenResponse.status).toBe(200);
      const token = (yield* json<unknown>(tokenResponse)) as {
        access_token: string;
        scope: string;
      };
      expect(token.scope).toBe("orchestration:read orchestration:operate");

      expect((yield* exchange(verifier)).status).toBe(400);

      for (const scheme of ["Bearer", "bearer", "bEaReR"]) {
        const client = yield* auth.authenticateMcpClient(
          HttpServerRequest.fromWeb(
            at("/mcp", { headers: { authorization: `${scheme} ${token.access_token}` } }),
          ),
        );
        expect(client).toMatchObject({ label: "Claude Code", access: "auto" });
      }

      const session = yield* handler(
        at("/api/auth/session", { headers: { authorization: `Bearer ${token.access_token}` } }),
      );
      expect(yield* json<unknown>(session)).toMatchObject({ authenticated: false });
      const ticket = yield* handler(
        at("/api/auth/websocket-ticket", {
          method: "POST",
          headers: { authorization: `Bearer ${token.access_token}` },
        }),
      );
      expect(ticket.status).toBe(401);

      // Revocation ends only an MCP client's own session; any other token is answered alike and kept.
      const owner = yield* auth.exchangeBootstrapCredentialForAccessToken(
        (yield* auth.issuePairingCredential()).credential,
        undefined,
        { deviceType: "desktop" },
      );
      const bearer = (token: string) =>
        HttpServerRequest.fromWeb(at("/api", { headers: { authorization: `Bearer ${token}` } }));
      for (const other of ["not-a-token", owner.access_token]) {
        expect((yield* handler(at("/oauth/mcp/revoke", form({ token: other })))).status).toBe(200);
      }
      yield* auth.authenticateHttpRequest(bearer(owner.access_token));
      const revoked = yield* handler(at("/oauth/mcp/revoke", form({ token: token.access_token })));
      expect(revoked.status).toBe(200);
      yield* auth.authenticateMcpClient(bearer(token.access_token)).pipe(Effect.flip);
    }),
  ),
);

it.effect("signs in a hosted agent with an https callback that asked for a client secret", () =>
  withRoutes((handler, auth) =>
    Effect.gen(function* () {
      const callbackUrl = "https://bot.example/oauth/callback";
      const registered = yield* handler(
        at("/oauth/mcp/register", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: encodeJson({
            client_name: "Hosted bot",
            redirect_uris: [callbackUrl],
            token_endpoint_auth_method: "client_secret_post",
          }),
        }),
      );
      expect(registered.status).toBe(201);
      const client = (yield* json<unknown>(registered)) as {
        client_id: string;
        token_endpoint_auth_method: string;
      };
      expect(client.token_endpoint_auth_method).toBe("none");

      const params = authorizeParams(client.client_id, callbackUrl);
      const details = yield* handler(postJson("/oauth/mcp/approval", params)).pipe(
        Effect.flatMap(json<Record<string, unknown>>),
      );
      expect(details).toMatchObject({ clientName: "Hosted bot", redirectHost: "bot.example" });

      const pairing = yield* auth.issuePairingCredential();
      const approved = yield* decide(handler, params, {
        _tag: "pairing-code",
        access: "approval-required",
        code: pairing.credential,
      });
      const callback = new URL(approved.redirectTo!);
      expect(`${callback.origin}${callback.pathname}`).toBe(callbackUrl);

      const tokenResponse = yield* handler(
        at(
          "/oauth/mcp/token",
          form({
            grant_type: "authorization_code",
            code: callback.searchParams.get("code")!,
            redirect_uri: callbackUrl,
            client_id: client.client_id,
            client_secret: "unused",
            code_verifier: verifier,
          }),
        ),
      );
      expect(tokenResponse.status).toBe(200);
      const token = (yield* json<unknown>(tokenResponse)) as { access_token: string };
      const signedIn = yield* auth.authenticateMcpClient(
        HttpServerRequest.fromWeb(
          at("/mcp", { headers: { authorization: `Bearer ${token.access_token}` } }),
        ),
      );
      expect(signedIn).toMatchObject({ label: "Hosted bot", access: "approval-required" });
    }),
  ),
);

it.effect("issues no session for a sign-in approved before all other sessions were revoked", () =>
  withRoutes((handler, auth) =>
    Effect.gen(function* () {
      const clientId = yield* registeredClientId(handler);
      const params = authorizeParams(clientId);
      const approved = yield* decide(handler, params, {
        _tag: "pairing-code",
        access: "approval-required",
        code: (yield* auth.issuePairingCredential()).credential,
      });
      const code = new URL(approved.redirectTo!).searchParams.get("code")!;
      const owner = yield* auth.issueSession();
      yield* auth.revokeOtherClientSessions(owner.sessionId);

      const response = yield* handler(
        at(
          "/oauth/mcp/token",
          form({
            grant_type: "authorization_code",
            code,
            redirect_uri: params.redirect_uri,
            client_id: clientId,
            code_verifier: verifier,
          }),
        ),
      );
      expect(response.status).toBe(400);
      expect(yield* json<unknown>(response)).toEqual({
        error: "invalid_grant",
        error_description: "The authorization code is invalid or expired.",
      });
      expect((yield* auth.listSessions()).map((session) => session.sessionId)).toEqual([
        owner.sessionId,
      ]);
    }),
  ),
);

it.effect("rejects a wrong PKCE verifier and spends the code", () =>
  withRoutes((handler, auth) =>
    Effect.gen(function* () {
      const clientId = yield* registeredClientId(handler);
      const pairing = yield* auth.issuePairingCredential();
      const params = authorizeParams(clientId);
      const approved = yield* decide(handler, params, {
        _tag: "pairing-code",
        access: "approval-required",
        code: pairing.credential,
      });
      const code = new URL(approved.redirectTo!).searchParams.get("code")!;
      const exchange = (codeVerifier: string) =>
        handler(
          at(
            "/oauth/mcp/token",
            form({
              grant_type: "authorization_code",
              code,
              redirect_uri: params.redirect_uri,
              client_id: clientId,
              code_verifier: codeVerifier,
            }),
          ),
        );
      const wrong = yield* exchange("b".repeat(64));
      expect(wrong.status).toBe(400);
      expect(yield* json<unknown>(wrong)).toMatchObject({ error: "invalid_grant" });
      expect((yield* exchange(verifier)).status).toBe(400);
    }),
  ),
);

it.effect(
  "denies and refuses codes bound to another client's key or without the scopes it grants",
  () =>
    withRoutes((handler, auth) =>
      Effect.gen(function* () {
        const clientId = yield* registeredClientId(handler);
        const params = authorizeParams(clientId);

        const denied = yield* decide(handler, params, { _tag: "deny" });
        const deniedUrl = new URL(denied.redirectTo!);
        expect(deniedUrl.searchParams.get("error")).toBe("access_denied");
        expect(deniedUrl.searchParams.get("state")).toBe("state-1");

        const approveWith = (code: string) =>
          decide(handler, params, { _tag: "pairing-code", access: "auto", code });

        const bound = yield* auth.createPairingLink({
          proofKeyThumbprint: "device-key-thumbprint",
        });
        expect((yield* approveWith(bound.credential)).status).toBe(400);
        const stillValid = yield* auth
          .exchangeBootstrapCredentialForAccessToken(
            bound.credential,
            undefined,
            { deviceType: "mobile" },
            { proofKeyThumbprint: "device-key-thumbprint" },
          )
          .pipe(
            Effect.as(true),
            Effect.orElseSucceed(() => false),
          );
        expect(stillValid).toBe(true);

        const readOnly = yield* auth.issuePairingCredential({ scopes: ["orchestration:read"] });
        const readOnlyResponse = yield* approveWith(readOnly.credential);
        expect(readOnlyResponse.status).toBe(400);
        expect(readOnlyResponse.message).toContain("cannot grant this access");
        const operator = yield* auth.issuePairingCredential({
          scopes: ["orchestration:read", "orchestration:operate"],
        });
        const operatorFull = yield* decide(handler, params, {
          _tag: "pairing-code",
          access: "full-access",
          code: operator.credential,
        });
        expect(operatorFull.status).toBe(400);

        const readOnlyApproval = yield* decide(handler, params, {
          _tag: "pairing-code",
          access: "read-only",
          code: readOnly.credential,
        });
        expect(readOnlyApproval.status).toBe(200);
        const readOnlyToken = yield* handler(
          at(
            "/oauth/mcp/token",
            form({
              grant_type: "authorization_code",
              code: new URL(readOnlyApproval.redirectTo!).searchParams.get("code")!,
              redirect_uri: params.redirect_uri,
              client_id: clientId,
              code_verifier: verifier,
              resource: `${ORIGIN}/mcp`,
            }),
          ),
        ).pipe(Effect.flatMap(json<{ access_token: string; scope: string }>));
        expect(readOnlyToken.scope).toBe("orchestration:read");
        const readOnlyClient = yield* auth.authenticateMcpClient(
          HttpServerRequest.fromWeb(
            at("/mcp", { headers: { authorization: `Bearer ${readOnlyToken.access_token}` } }),
          ),
        );
        expect(readOnlyClient.access).toBe("read-only");
      }),
    ),
);

it.effect("an app approval code approves only an app sign-in, at its own level", () =>
  withRoutes((handler, auth) =>
    Effect.gen(function* () {
      const clientId = yield* registeredClientId(handler);
      const params = authorizeParams(clientId);
      const issued = yield* auth.issuePairingCredential({ access: "approval-required" });
      expect(issued.access).toBe("approval-required");
      const code = issued.credential;
      expect(code).toMatch(/^t3code-pairing-credential-SUPERVISED-[2-9A-HJ-NP-Z]{12}$/);

      // Signing in a browser, a token exchange and linking all refuse it and leave it unspent.
      const browser = yield* handler(
        at("/api/auth/browser-session", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: encodeJson({ credential: code }),
        }),
      );
      expect(browser.status).toBe(401);
      const exchanged = yield* auth
        .exchangeBootstrapCredentialForAccessToken(code, undefined, { deviceType: "bot" })
        .pipe(Effect.flip);
      expect(exchanged._tag).toBe("ServerAuthInvalidCredentialError");
      const peer = yield* handler(
        at("/oauth/mcp/register", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: encodeJson({
            client_name: "Studio",
            software_id: MCP_PEER_LINK_SOFTWARE_ID,
            redirect_uris: [REDIRECT],
          }),
        }),
      ).pipe(Effect.flatMap(json<{ client_id: string }>));
      const linked = yield* decide(handler, authorizeParams(peer.client_id), {
        _tag: "pairing-code",
        access: "approval-required",
        code,
      });
      expect(linked.status).toBe(400);

      // Supervised and Auto share scopes, so only the code's own level may spend it.
      const otherLevel = yield* decide(handler, params, {
        _tag: "pairing-code",
        access: "auto",
        code,
      });
      expect(otherLevel.status).toBe(400);

      const approved = yield* decide(handler, params, {
        _tag: "pairing-code",
        access: "approval-required",
        code: code.toLowerCase(),
      });
      expect(approved.status).toBe(200);
      const token = yield* handler(
        at(
          "/oauth/mcp/token",
          form({
            grant_type: "authorization_code",
            code: new URL(approved.redirectTo!).searchParams.get("code")!,
            redirect_uri: params.redirect_uri,
            client_id: clientId,
            code_verifier: verifier,
          }),
        ),
      ).pipe(Effect.flatMap(json<{ access_token: string }>));
      const signedIn = yield* auth.authenticateMcpClient(
        HttpServerRequest.fromWeb(
          at("/mcp", { headers: { authorization: `Bearer ${token.access_token}` } }),
        ),
      );
      expect(signedIn.access).toBe("approval-required");
      expect(
        (yield* decide(handler, params, {
          _tag: "pairing-code",
          access: "approval-required",
          code,
        })).status,
      ).toBe(400);
    }),
  ),
);

it.effect(
  "sends an app sign-in on the linked tunnel to the hosted app, and a link to its own page",
  () =>
    Effect.gen(function* () {
      const handoff = (tunnelHostname: string, peerLink = false) =>
        withRoutes(
          (handler) =>
            Effect.gen(function* () {
              const registered = yield* handler(
                at("/oauth/mcp/register", {
                  method: "POST",
                  headers: { "content-type": "application/json" },
                  body: encodeJson({
                    client_name: "Agent",
                    redirect_uris: [REDIRECT],
                    token_endpoint_auth_method: "none",
                    ...(peerLink ? { software_id: MCP_PEER_LINK_SOFTWARE_ID } : {}),
                  }),
                }),
              ).pipe(Effect.flatMap(json<{ client_id: string }>));
              const query = new URLSearchParams(
                authorizeParams(registered.client_id, "http://localhost:51234/callback"),
              );
              const response = yield* handler(at(`/oauth/mcp/authorize?${query}`));
              return { location: response.headers.get("location")!, query: query.toString() };
            }),
          { ...notLinked, linked: true, tunnelHostname },
        );

      const onTunnel = yield* handoff("box.example.ts.net");
      const hosted = new URL(onTunnel.location);
      expect(`${hosted.origin}${hosted.pathname}`).toBe("https://app.t3.codes/approve-agent");
      expect(hosted.searchParams.get("environment")).toEqual(expect.any(String));
      hosted.searchParams.delete("environment");
      expect(hosted.searchParams.toString()).toBe(onTunnel.query);

      const elsewhere = yield* handoff("other.t3coderelay.com");
      expect(elsewhere.location).toBe(`/connect-agent?${elsewhere.query}`);
      const peerLink = yield* handoff("box.example.ts.net", true);
      expect(peerLink.location).toBe(`/connect-agent?${peerLink.query}`);
    }),
);

it.effect("one-click approves only access the browser session holds the scopes for", () =>
  withRoutes((handler, auth) =>
    Effect.gen(function* () {
      const clientId = yield* registeredClientId(handler);
      const params = authorizeParams(clientId);
      const browserCookie = (scopes: NonNullable<AuthCreatePairingCredentialInput["scopes"]>) =>
        Effect.gen(function* () {
          const pairing = yield* auth.issuePairingCredential({ scopes });
          const response = yield* handler(
            at("/api/auth/browser-session", {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: encodeJson({ credential: pairing.credential }),
            }),
          );
          return response.headers.getSetCookie()[0]!.split(";", 1)[0]!;
        });
      const details = (cookie: string) =>
        handler(postJson("/oauth/mcp/approval", params, cookie)).pipe(
          Effect.flatMap(json<{ csrfToken?: string; oneClickAccess?: ReadonlyArray<string> }>),
        );

      const admin = yield* browserCookie([...AuthStandardClientScopes]);
      const adminDetails = yield* details(admin);
      expect(adminDetails.csrfToken).toEqual(expect.any(String));
      expect(adminDetails.oneClickAccess).toEqual([
        "read-only",
        "approval-required",
        "auto-accept-edits",
        "auto",
        "full-access",
      ]);
      const oneClick = yield* decide(
        handler,
        params,
        { _tag: "browser-session", access: "auto", csrfToken: adminDetails.csrfToken! },
        admin,
      );
      expect(new URL(oneClick.redirectTo!).searchParams.get("code")).toEqual(expect.any(String));

      const accessOnly = yield* browserCookie(["access:read", "access:write"]);
      expect((yield* details(accessOnly)).csrfToken).toBeUndefined();
      const forged = yield* decide(
        handler,
        params,
        { _tag: "browser-session", access: "auto", csrfToken: "forged" },
        accessOnly,
      );
      expect(forged.status).toBe(400);
      expect(forged.message).toContain("Enter a pairing code instead");

      const reader = yield* browserCookie(["access:write", "orchestration:read"]);
      const readerDetails = yield* details(reader);
      expect(readerDetails.csrfToken).toEqual(expect.any(String));
      expect(readerDetails.oneClickAccess).toEqual(["read-only"]);
      const tooBroad = yield* decide(
        handler,
        params,
        { _tag: "browser-session", access: "auto", csrfToken: readerDetails.csrfToken! },
        reader,
      );
      expect(tooBroad.status).toBe(400);
      const readOnly = yield* decide(
        handler,
        params,
        { _tag: "browser-session", access: "read-only", csrfToken: readerDetails.csrfToken! },
        reader,
      );
      expect(new URL(readOnly.redirectTo!).searchParams.get("code")).toEqual(expect.any(String));

      // The hosted app approves with the owner's T3 Connect session, which sends no cookie.
      const connect = `Bearer ${(yield* auth.issueSession({ scopes: [...AuthStandardClientScopes] })).token}`;
      const connectDetails = yield* details(connect);
      expect(connectDetails.oneClickAccess).toContain("full-access");
      const viaConnect = yield* decide(
        handler,
        params,
        { _tag: "browser-session", access: "auto", csrfToken: connectDetails.csrfToken! },
        connect,
      );
      expect(new URL(viaConnect.redirectTo!).searchParams.get("code")).toEqual(expect.any(String));

      // The hosted app may load and decide with two credentials minted for the same browser key.
      const key = makeDpopKey();
      const dpopSession = (thumbprint: string) =>
        auth.issuePairingCredential({ scopes: [...AuthStandardClientScopes] }).pipe(
          Effect.flatMap((pairing) =>
            auth.exchangeBootstrapCredentialForAccessToken(
              pairing.credential,
              undefined,
              { deviceType: "desktop" },
              { proofKeyThumbprint: thumbprint },
            ),
          ),
          Effect.map((exchanged) => exchanged.access_token),
        );
      const iat = Math.floor((yield* Clock.currentTimeMillis) / 1_000);
      const dpopHeaders = (signer: typeof key, token: string, path: string) => ({
        authorization: `DPoP ${token}`,
        dpop: signer.sign({ method: "POST", url: `${ORIGIN}${path}`, token, iat }),
      });
      const loadedWith = yield* dpopSession(key.thumbprint);
      const loaded = yield* handler(
        postJson(
          "/oauth/mcp/approval",
          params,
          dpopHeaders(key, loadedWith, "/oauth/mcp/approval"),
        ),
      ).pipe(Effect.flatMap(json<{ csrfToken?: string }>));
      const renewed = yield* dpopSession(key.thumbprint);
      const sameKey = yield* decide(
        handler,
        params,
        { _tag: "browser-session", access: "auto", csrfToken: loaded.csrfToken! },
        dpopHeaders(key, renewed, "/oauth/mcp/decision"),
      );
      expect(new URL(sameKey.redirectTo!).searchParams.get("code")).toEqual(expect.any(String));
      const otherKey = makeDpopKey();
      const elsewhere = yield* decide(
        handler,
        params,
        { _tag: "browser-session", access: "auto", csrfToken: loaded.csrfToken! },
        dpopHeaders(otherKey, yield* dpopSession(otherKey.thumbprint), "/oauth/mcp/decision"),
      );
      expect(elsewhere.status).toBe(400);
    }),
  ),
);

it("matches loopback redirects on everything but the port, and https redirects exactly", () => {
  const matches = McpOAuth.redirectMatches;
  expect(matches("http://localhost/callback", "http://localhost:9/callback")).toBe(true);
  expect(matches("http://127.0.0.1:1/callback", "http://127.0.0.1:2/callback")).toBe(true);
  expect(matches("http://localhost/callback", "http://127.0.0.1/callback")).toBe(false);
  expect(matches("http://localhost/callback", "https://localhost/callback")).toBe(false);
  expect(matches("https://bot.example/cb", "https://bot.example/cb")).toBe(true);
  expect(matches("https://bot.example/cb", "https://bot.example:8443/cb")).toBe(false);
  expect(matches("https://bot.example/cb", "https://bot.example/cb?x=1")).toBe(false);
  expect(matches("https://bot.example/cb", "https://evil.example/cb")).toBe(false);
});

it.effect(
  "binds one Kitshn decision to the browser, app and target, then rotates and revokes locally",
  () =>
    Effect.gen(function* () {
      const connection = yield* KitshnConnection.make;
      let apps!: KitshnMcp.KitshnMcp["Service"];
      const owner = "person-a";
      let leafId: string | undefined = owner;
      let state = "pending";
      let connectionId = "";
      let paused = false;
      let leased = true;
      let local = false;
      const clientOps: string[] = [];
      const op = "t3.mcp.auto";
      const visitor = { "cf-access-jwt-assertion": "synthetic" };
      const cardId = "entry";
      const entryPlaceId = TEST_REGISTERED.machineId;
      const memberId = "client-member";
      let grantedMember = memberId;
      yield* connection.attach({
        registered: TEST_REGISTERED,
        answerOp: () => Effect.void,
        endStream: () => Effect.void,
        request: (input) =>
          Effect.sync(() => {
            if (input.type === "check")
              return {
                allowed: true,
                visitor: { verifier: "person", externalId: "address", leafId, passkey: false },
                reason: null,
              };
            const grant = {
              entryPlaceId,
              memberId: grantedMember,
              connectionId,
              op,
              level: "use",
              endsAt: null,
            };
            if (input.type === "client-grants")
              return {
                paused,
                grants:
                  leased && connectionId
                    ? [
                        { ...grant, cardId: "work", placeId: "peer" },
                        ...(local ? [{ ...grant, cardId, placeId: entryPlaceId }] : []),
                      ]
                    : [],
              };
            if (input.type !== "call-op") throw new Error(input.type);
            clientOps.push(input.op);
            if (input.op === "client.propose") {
              const proposal = input.input as {
                connectionId: string;
                modes: ReadonlyArray<{ op: string; level: string }>;
              };
              expect(proposal).toMatchObject({
                cardId,
                initiatorId: owner,
                clientName: "Claude Code",
                redirectHost: "localhost",
                returnHost: "box.example.ts.net",
                returnPath: "/oauth/mcp/kitshn-continue",
              });
              expect(proposal.modes.map((m) => [m.op, m.level])).toEqual([
                ["t3.mcp.read_only", "view"],
                ["t3.mcp.approval_required", "use"],
                ["t3.mcp.auto_accept_edits", "use"],
                ["t3.mcp.auto", "use"],
                ["t3.mcp.full_access", "control"],
              ]);
              connectionId = proposal.connectionId;
              return { url: "https://kitshn.example/consent" };
            }
            expect(input.input).toEqual({ cardId, connectionId });
            if (input.op === "client.disconnect") return { ok: true };
            return {
              state,
              memberId,
              op,
              endsAt: null,
              cardIds: ["work", cardId],
              url: "https://kitshn.example/manage",
            };
          }),
      });
      yield* connection.setAppCardId(cardId);
      yield* connection.setSiteOrigin("https://site.example", ORIGIN);
      yield* connection.publish({
        type: "exposures-changed",
        accepted: [{ cardId, hostname: new URL(ORIGIN).hostname }],
      });
      yield* withRoutes(
        (handler) =>
          Effect.gen(function* () {
            const metadata = yield* json<Record<string, unknown>>(
              yield* handler(at("/.well-known/oauth-authorization-server")),
            );
            expect(metadata.grant_types_supported).toEqual(["authorization_code", "refresh_token"]);
            expect(metadata.revocation_endpoint).toBeUndefined();
            const registration = yield* json<{ client_id: string; grant_types: string[] }>(
              yield* register(handler),
            );
            expect(registration.grant_types).toEqual(metadata.grant_types_supported);
            const clientId = registration.client_id;
            const params = authorizeParams(clientId);
            const path = "/oauth/mcp/authorize?" + new URLSearchParams(params);
            const start = () => handler(at(path, { headers: visitor }));
            expect((yield* handler(at(path))).status).toBe(400);
            leafId = undefined;
            expect((yield* start()).status).toBe(400);
            leafId = owner;
            const redirect = yield* start();
            expect(redirect.headers.get("location")).toBe("https://kitshn.example/consent");
            const cookie = redirect.headers.get("set-cookie")!.split(";")[0]!;
            const resume = (value = cookie) =>
              handler(
                at("/oauth/mcp/kitshn-continue?connectionId=" + connectionId, {
                  headers: { ...visitor, cookie: value },
                }),
              );
            expect((yield* resume("")).status).toBe(400);
            leafId = "person-b";
            expect((yield* resume()).status).toBe(400);
            leafId = owner;
            expect((yield* resume()).status).toBe(200);
            state = "approved";
            leased = false;
            const waiting = yield* resume();
            expect(waiting.status).toBe(200);
            expect(waiting.headers.get("refresh")).toBe(
              "2; url=/oauth/mcp/kitshn-continue?connectionId=" + connectionId + "&retry=1",
            );
            const stopped = yield* handler(
              at("/oauth/mcp/kitshn-continue?connectionId=" + connectionId + "&retry=5", {
                headers: { ...visitor, cookie },
              }),
            );
            expect(stopped.headers.has("refresh")).toBe(false);
            leased = true;
            const callback = new URL((yield* resume()).headers.get("location")!);
            expect(callback.searchParams.get("state")).toBe(params.state);
            expect(callback.searchParams.get("iss")).toBe(ORIGIN);
            expect((yield* resume()).headers.get("location")).toBe(callback.href);
            const exchange = {
              grant_type: "authorization_code",
              code: callback.searchParams.get("code")!,
              redirect_uri: params.redirect_uri,
              client_id: clientId,
              code_verifier: verifier,
            };
            const token = (input: Record<string, string>) =>
              handler(at("/oauth/mcp/token", form(input)));
            leased = false;
            expect((yield* token(exchange)).status).toBe(400);
            leased = true;
            type Tokens = { access_token: string; refresh_token: string; expires_in: number };
            const attempts = yield* Effect.forEach([exchange, exchange], token, {
              concurrency: "unbounded",
            });
            expect(attempts.map((response) => response.status).toSorted((a, b) => a - b)).toEqual([
              200, 400,
            ]);
            const first = yield* json<Tokens>(attempts.find((response) => response.ok)!);
            expect(first.expires_in).toBe(900);
            expect((yield* token(exchange)).status).toBe(400);
            expect((yield* resume()).status).toBe(400);
            const caller = yield* apps.authenticate(first.access_token, ORIGIN);
            expect(caller?.delegation.local).toBe(false);
            expect(caller?.delegation.targets.map((g) => g.placeId)).toEqual(["peer"]);
            expect(
              yield* apps.authenticate(first.access_token, "https://wrong.example"),
            ).toBeUndefined();
            const renew = {
              grant_type: "refresh_token",
              client_id: clientId,
              refresh_token: first.refresh_token,
            };
            for (const malformed of [
              { grant_type: "refresh_token" },
              { ...renew, refresh_token: "bad" },
            ]) {
              expect(yield* json<unknown>(yield* token(malformed))).toMatchObject({
                error: "invalid_grant",
              });
            }
            local = true;
            paused = true;
            expect((yield* apps.authenticate(first.access_token, ORIGIN))?.access).toBe(
              "read-only",
            );
            expect((yield* token(renew)).status).toBe(503);
            expect(yield* caller!.delegation.current).toBe(false);
            paused = false;
            yield* connection.publish({ type: "exposures-changed", accepted: [] });
            expect((yield* token(renew)).status).toBe(503);
            expect(yield* apps.handles(ORIGIN)).toBe(true);
            expect(yield* apps.handles("https://independent.example")).toBe(false);
            yield* connection.setSiteOrigin(null);
            expect(yield* apps.handles(ORIGIN)).toBe(true);
            expect(yield* apps.enabled(ORIGIN)).toBe(false);
            yield* connection.setSiteOrigin("https://site.example");
            expect(yield* apps.handles(ORIGIN)).toBe(false);
            yield* connection.setSiteOrigin("https://site.example", ORIGIN);
            yield* connection.publish({
              type: "exposures-changed",
              accepted: [{ cardId, hostname: new URL(ORIGIN).hostname }],
            });
            grantedMember = "other-member";
            expect((yield* token(renew)).status).toBe(400);
            grantedMember = memberId;
            leased = false;
            expect(yield* apps.authenticate(first.access_token, ORIGIN)).toBeUndefined();
            expect((yield* token(renew)).status).toBe(400);
            leased = true;
            const second = yield* json<Tokens>(yield* token(renew));
            expect(second.refresh_token).not.toBe(first.refresh_token);
            expect(
              (yield* token({ ...renew, refresh_token: first.refresh_token + "x" })).status,
            ).toBe(400);
            expect(yield* apps.authenticate(first.access_token, ORIGIN)).toBeUndefined();
            expect((yield* apps.authenticate(second.access_token, ORIGIN))?.access).toBe("auto");
            expect(clientOps).toEqual([
              "client.propose",
              "client.status",
              "client.status",
              "client.status",
              "client.status",
              "client.status",
            ]);
            const managed = yield* handler(at("/oauth/mcp/apps", { headers: visitor }));
            expect(yield* Effect.promise(() => managed.text())).toContain(
              "https://kitshn.example/manage",
            );
            // Both tokens refer to the same session. Only one withdrawal can win.
            const revoked = yield* Effect.forEach(
              [second.refresh_token, second.access_token],
              (token) => handler(at("/oauth/mcp/revoke", form({ token }))),
              { concurrency: "unbounded" },
            );
            expect(revoked.map((response) => response.status)).toEqual([200, 200]);
            expect(clientOps.filter((op) => op === "client.disconnect")).toHaveLength(1);
            expect(yield* apps.authenticate(second.access_token, ORIGIN)).toBeUndefined();
            for (const mismatch of [
              { redirect_uri: REDIRECT },
              { code_verifier: "a".repeat(43) },
              { resource: "https://other.example/mcp" },
              { client_id: "different" },
            ]) {
              const retry = yield* start();
              const result = yield* resume(retry.headers.get("set-cookie")!.split(";")[0]);
              const code = new URL(result.headers.get("location")!).searchParams.get("code")!;
              expect((yield* token({ ...exchange, code, ...mismatch })).status).toBe(400);
              expect(clientOps.at(-1)).toBe("client.disconnect");
              expect((yield* token({ ...exchange, code })).status).toBe(400);
            }
            const denied = yield* start();
            state = "denied";
            const deniedResult = yield* resume(denied.headers.get("set-cookie")!.split(";")[0]);
            expect(new URL(deniedResult.headers.get("location")!).searchParams.get("error")).toBe(
              "access_denied",
            );
          }),
        notLinked,
        {
          connection,
          capture: (value) => {
            apps = value;
          },
        },
      );
    }),
);

it.effect(
  "resumes a browser request and an unspent code after a restart and bounds renewal by the original grant",
  () =>
    Effect.gen(function* () {
      const plugin = yield* KitshnConnection.make;
      const cardId = "studio";
      const issuer = ORIGIN;
      const request = HttpServerRequest.fromWeb(
        at("/oauth/mcp/authorize", { headers: { "cf-access-jwt-assertion": "synthetic" } }),
      );
      const owner = { verifier: "person", leafId: "person", externalId: "person", passkey: false };
      let connectionId = "";
      const op = "t3.mcp.read_only";
      let endsAt: number | null = 20 * 60_000;
      const withdrawals = new Set<string>();
      const cleaned = yield* Deferred.make<void>();
      const interrupted = yield* Deferred.make<void>();
      let failed = false;
      const url = "https://kitshn.example/consent";
      yield* plugin.attach({
        registered: TEST_REGISTERED,
        answerOp: () => Effect.void,
        endStream: () => Effect.void,
        request: (input) =>
          Effect.sync(() => {
            const grant = {
              memberId: "app",
              entryPlaceId: TEST_REGISTERED.machineId,
              connectionId,
              op,
              endsAt,
              cardId,
              placeId: TEST_REGISTERED.machineId,
              level: "view",
            };
            if (input.type === "check") return { visitor: owner, allowed: true, reason: null };
            if (input.type === "client-grants")
              return { paused: false, grants: connectionId ? [grant] : [] };
            if (input.type === "call-op" && input.op === "client.propose") {
              connectionId = (input.input as { connectionId: string }).connectionId;
              return { url };
            }
            if (input.type === "call-op" && input.op === "client.disconnect") {
              if (!failed) {
                failed = true;
                return { ok: false };
              }
              withdrawals.add((input.input as { connectionId: string }).connectionId);
              return { ok: true };
            }
            return {
              url,
              state: "approved",
              memberId: grant.memberId,
              cardIds: [cardId],
              op,
              endsAt,
            };
          }).pipe(
            Effect.tap(() =>
              withdrawals.size === 2
                ? Deferred.succeed(cleaned, undefined)
                : failed
                  ? Deferred.succeed(interrupted, undefined)
                  : Effect.void,
            ),
          ),
      });
      yield* plugin.setAppCardId(cardId);
      yield* plugin.setSiteOrigin(issuer);
      yield* plugin.publish({
        type: "exposures-changed",
        accepted: [{ cardId, hostname: new URL(issuer).hostname }],
      });
      const restart = <A, E>(use: (apps: KitshnMcp.KitshnMcp["Service"]) => Effect.Effect<A, E>) =>
        Effect.flatMap(KitshnMcp.KitshnMcp, use).pipe(
          Effect.provide(KitshnMcp.layer),
          Effect.provideService(KitshnConnection.KitshnConnection, plugin),
          Effect.scoped,
        );
      const urls = { issuer, resource: issuer + "/mcp" };
      const begin = restart((apps) =>
        apps.start(
          request,
          {
            ...urls,
            client: { clientId: "id", name: "App", redirectUris: [REDIRECT], peerLink: false },
            state: Redacted.make("state"),
            redirectUri: REDIRECT,
            codeChallenge: challenge,
          },
          undefined,
        ),
      );
      const resume = (start: Effect.Success<typeof begin>) =>
        restart((apps) =>
          apps.resume(
            HttpServerRequest.fromWeb(
              at("/oauth/mcp/kitshn-continue", {
                headers: {
                  "cf-access-jwt-assertion": "synthetic",
                  cookie: start.cookieName + "=" + start.cookie,
                },
              }),
            ),
            issuer,
            connectionId,
          ),
        );
      const browser = yield* begin;
      const approved = yield* resume(browser);
      const code = new URL(approved.url!).searchParams.get("code")!;
      const exchangeCode = (code: string) =>
        restart((apps) =>
          apps.exchange(
            request,
            urls,
            {
              grant_type: "authorization_code",
              client_id: "id",
              redirect_uri: REDIRECT,
              code: Redacted.make(code),
              code_verifier: Redacted.make(verifier),
            },
            () => Effect.succeed(true),
          ),
        );
      const first = yield* exchangeCode(code);
      yield* TestClock.adjust("15 minutes");
      expect(
        yield* restart((apps) => apps.authenticate(first.access_token, issuer)),
      ).toBeUndefined();
      const renew = (refresh: string) =>
        restart((apps) =>
          apps.exchange(
            request,
            urls,
            { grant_type: "refresh_token", client_id: "id", refresh_token: Redacted.make(refresh) },
            () => Effect.succeed(false),
          ),
        );
      const rotated = yield* renew(first.refresh_token);
      expect(rotated.expires_in).toBe(300);
      const activeId = connectionId;
      const stale = yield* begin;
      yield* TestClock.adjust("10 minutes");
      expect(yield* Effect.flip(renew(rotated.refresh_token))).toMatchObject({
        error: "invalid_grant",
      });
      expect(yield* Effect.flip(resume(stale))).toMatchObject({ _tag: "KitshnRequestError" });
      yield* restart(() => Deferred.await(interrupted));
      yield* restart(() => Deferred.await(cleaned));
      expect(withdrawals).toEqual(new Set([activeId, connectionId]));

      endsAt = null;
      const persistent = yield* resume(yield* begin);
      const issued = yield* exchangeCode(new URL(persistent.url!).searchParams.get("code")!);
      yield* TestClock.adjust("29 days");
      const renewed = yield* renew(issued.refresh_token);
      yield* TestClock.adjust("2 days");
      const beyondInitial = yield* renew(renewed.refresh_token);
      expect(beyondInitial.expires_in).toBe(900);
      // Reuse after multiple rotations and restarts retires the whole connection.
      expect(yield* Effect.flip(renew(issued.refresh_token))).toMatchObject({
        error: "invalid_grant",
      });
      expect(withdrawals.has(connectionId)).toBe(true);
      expect(
        yield* restart((apps) => apps.authenticate(beyondInitial.access_token, issuer)),
      ).toBeUndefined();
      expect(yield* Effect.flip(renew(beyondInitial.refresh_token))).toMatchObject({
        error: "invalid_grant",
      });
      const idle = yield* resume(yield* begin);
      const expiring = yield* exchangeCode(new URL(idle.url!).searchParams.get("code")!);
      yield* TestClock.adjust("31 days");
      expect(yield* Effect.flip(renew(expiring.refresh_token))).toMatchObject({
        error: "invalid_grant",
      });
    }).pipe(
      Effect.provide(
        layerEnvironmentAuth.pipe(
          Layer.provideMerge(Layer.merge(NodeServices.layer, NodeCrypto.layer)),
        ),
      ),
    ),
);

it.effect(
  "gives outside clients thread links that do not need T3 Connect when a policy turns it off",
  () => {
    const layerPolicy = ManagedPolicy.layerTest({
      schemaVersion: 1,
      organization: "Example",
      limits: { connect: false },
    });
    const layerAuth = EnvironmentAuth.layer.pipe(
      Layer.provide(layerPolicy),
      Layer.provide(Sqlite.layerMemory),
      Layer.provideMerge(ServerSecretStore.layer),
      Layer.provideMerge(ServerEnvironment.layerIdentity),
      Layer.provide(layerConfig),
    );
    const layerSettings = Layer.unwrap(
      ManagedPolicy.ManagedPolicy.pipe(
        Effect.map((policy) => ServerSettings.layerTest({}, policy.summary)),
      ),
    ).pipe(Layer.provide(layerPolicy));
    return Effect.gen(function* () {
      const auth = yield* EnvironmentAuth.EnvironmentAuth;
      const authenticator = yield* McpHttpServer.McpClientAuthenticator;
      const client = yield* auth.issueMcpClientSession({
        label: "Script",
        access: "full-access",
        peerLink: false,
        client: { deviceType: "bot" },
      });
      const scope = yield* authenticator.authenticate(
        HttpServerRequest.fromWeb(
          new Request("http://127.0.0.1:39123/mcp", {
            headers: { authorization: `Bearer ${client.token}` },
          }),
        ),
      );
      if (scope === undefined || scope === "forbidden") throw new Error("Expected a scope");
      const link = McpInvocationContext.threadLinkFor(scope, ThreadId.make("thread-1"));
      expect(link.startsWith("https://app.t3.codes/")).toBe(false);
    }).pipe(
      Effect.provide(
        McpOAuth.layerMcpClientAuthenticator.pipe(
          Layer.provideMerge(layerAuth),
          Layer.provideMerge(layerPolicy),
          Layer.provideMerge(layerSettings),
          Layer.provideMerge(
            Layer.succeed(ServerEnvironment.ServerEnvironment, {
              getEnvironmentId: Effect.succeed(EnvironmentId.make("environment-1")),
              getDescriptor: Effect.die("unused"),
            }),
          ),
          Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
        ),
      ),
    );
  },
);
