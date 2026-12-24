import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { EnvironmentHttpApi } from "@t3tools/contracts/environmentHttp";
import { expect, it } from "@effect/vitest";
import * as Clock from "effect/Clock";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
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
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as ServerHttp from "../http.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as Sqlite from "../persistence/Sqlite.ts";
import * as EnvironmentAuth from "./EnvironmentAuth.ts";
import * as McpOAuth from "./McpOAuth.ts";
import * as McpOAuthHttp from "./mcpOAuthHttp.ts";
import * as ServerSecretStore from "./ServerSecretStore.ts";
import * as AuthHttp from "./http.ts";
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

const authorizeParams = (clientId: string, redirect = "http://localhost:51234/callback") => ({
  response_type: "code",
  client_id: clientId,
  redirect_uri: redirect,
  code_challenge: challenge,
  code_challenge_method: "S256",
  state: "state-1",
  resource: `${ORIGIN}/mcp`,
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
            // The daemon restarts: only the origins of the new connection count, and an address
            // that kitshn never served does not wait for them.
            const live = yield* connection.current;
            const duringRestart = Effect.fn(function* (hostnames: ReadonlyArray<string>) {
              yield* connection.hold;
              const asked = yield* Effect.forkChild(
                Effect.all([apps.enabled(ORIGIN), apps.authenticate(first.access_token, ORIGIN)], {
                  concurrency: "unbounded",
                }),
                { startImmediately: true },
              );
              expect(yield* apps.enabled("https://independent.example")).toBe(false);
              yield* connection.attach(live);
              expect(yield* connection.acceptedOrigins).toEqual([ORIGIN]);
              yield* connection.setSiteOrigin("https://site.example", ORIGIN);
              yield* connection.publish({
                type: "exposures-changed",
                accepted: hostnames.map((hostname) => ({ cardId, hostname })),
              });
              return yield* Fiber.join(asked);
            });
            expect(yield* duringRestart([])).toEqual([false, undefined]);
            yield* connection.publish({
              type: "exposures-changed",
              accepted: [{ cardId, hostname: new URL(ORIGIN).hostname }],
            });
            const [enabled, client] = yield* duringRestart([new URL(ORIGIN).hostname]);
            expect(enabled).toBe(true);
            expect(client?.access).toBe("auto");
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
