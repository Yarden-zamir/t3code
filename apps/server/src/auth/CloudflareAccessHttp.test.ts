import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  ACCESS_TOKEN_PREFIX,
  PAIRING_CREDENTIAL_PREFIX,
} from "@t3tools/contracts/forkCredentialPrefixes";
import {
  AuthAccessTokenType,
  AuthEnvironmentBootstrapTokenType,
  AuthTokenExchangeGrantType,
} from "@t3tools/contracts/auth";
import { EnvironmentHttpApi } from "@t3tools/contracts/environmentHttp";
import { expect, it } from "@effect/vitest";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Etag from "effect/http/Etag";
import * as HttpPlatform from "effect/http/HttpPlatform";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import * as HttpApi from "effect/http-api/HttpApi";
import * as HttpRouter from "effect/http/HttpRouter";

import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import { answerCheck, layerKitshnConnection } from "../fork/kitshn/KitshnConnection.testkit.ts";
import { KitshnRequestError } from "../fork/kitshn/KitshnConnection.ts";
import * as KitshnGrants from "../fork/kitshn/KitshnGrants.ts";
import * as EnvironmentAuth from "./EnvironmentAuth.ts";
import * as SessionStore from "./SessionStore.ts";
import * as ServerSecretStore from "./ServerSecretStore.ts";
import * as AuthHttp from "./http.ts";

const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

class AuthTestApi extends HttpApi.make("environment").add(EnvironmentHttpApi.groups.auth) {}

const ALLOWED = "token-of-dev";
const UNLISTED = "token-of-someone";
const UNANSWERED = "token-without-an-answer";

const layerConfig = ServerConfig.layerTest(process.cwd(), { prefix: "t3-auth-access-test-" });

// The daemon allows dev@example.com up to the level use on the app card and refuses any other token.
const answer = answerCheck((headers, level) =>
  headers["cf-access-jwt-assertion"] === ALLOWED
    ? {
        allowed: level !== "control",
        visitor: { verifier: "person", externalId: "dev@example.com", passkey: false },
        reason: level === "control" ? "no grant at control" : null,
      }
    : { allowed: false, visitor: null, reason: "no valid token" },
);
const layerKitshn = layerKitshnConnection((input) =>
  input.type === "check" && input.headers["cf-access-jwt-assertion"] === UNANSWERED
    ? Effect.fail(new KitshnRequestError({ message: "The daemon is not connected." }))
    : answer(input),
);

const layerGrants = KitshnGrants.layer.pipe(
  Layer.provide(layerKitshn),
  Layer.provide(SessionStore.layer),
  Layer.provide(ServerSecretStore.layer),
  Layer.provide(SqlitePersistence.layerMemory),
  Layer.provide(ServerEnvironment.layerIdentity),
  Layer.provide(layerConfig),
  Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

const layerRoutes = HttpApiBuilder.layer(AuthTestApi).pipe(
  Layer.provide(AuthHttp.layer),
  Layer.provide(AuthHttp.layerAuthenticatedAuth),
  Layer.provideMerge(
    EnvironmentAuth.layer.pipe(
      Layer.provide(ManagedPolicy.layerTest()),
      Layer.provide(SqlitePersistence.layerMemory),
      Layer.provide(ServerSecretStore.layer),
      Layer.provide(ServerEnvironment.layerIdentity),
      Layer.provide(layerGrants),
      Layer.provide(layerConfig),
    ),
  ),
  Layer.provide(layerConfig),
  Layer.provideMerge(
    HttpPlatform.layer.pipe(
      Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
      Layer.provideMerge(Etag.layerWeak),
    ),
  ),
  Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

const request = (path: string, init?: { method?: string; headers?: Record<string, string> }) =>
  new Request(`http://127.0.0.1${path}`, {
    method: init?.method ?? "GET",
    headers: { "content-type": "application/json", ...init?.headers },
    ...(init?.method === "POST" ? { body: encodeJson({}) } : {}),
  });

const unusedSecretStore = ServerSecretStore.ServerSecretStore.of({
  get: () => Effect.succeedNone,
  set: () => Effect.void,
  create: () => Effect.void,
  getOrCreateRandom: () => Effect.die("Not used by these routes."),
  remove: () => Effect.void,
});

it.effect("logs a kitshn visitor in through Access, without a pairing link", () =>
  Effect.gen(function* () {
    const random = yield* SecureRandom.SecureRandom;
    const requestContext = Context.make(SecureRandom.SecureRandom, random).pipe(
      Context.add(ServerSecretStore.ServerSecretStore, unusedSecretStore),
    );
    return yield* Effect.acquireUseRelease(
      Effect.sync(() => HttpRouter.toWebHandler(layerRoutes, { disableLogger: true })),
      (environment) =>
        Effect.promise(async () => {
          const allowed = ALLOWED;
          const unlisted = UNLISTED;

          const anonymous = await environment.handler(
            request("/api/auth/session", { headers: { "cf-access-jwt-assertion": unlisted } }),
            requestContext,
          );
          expect(await anonymous.json()).toMatchObject({ authenticated: false });
          expect(anonymous.headers.getSetCookie()).toHaveLength(0);

          const session = await environment.handler(
            request("/api/auth/session", { headers: { "cf-access-jwt-assertion": allowed } }),
            requestContext,
          );
          expect(await session.json()).toMatchObject({ authenticated: true });
          const cookie = session.headers.getSetCookie()[0]?.split(";", 1)[0] ?? "";
          expect(cookie).toMatch(/^t3_session_/);
          const withCookie = await environment.handler(
            request("/api/auth/session", {
              headers: { cookie, "cf-access-jwt-assertion": allowed },
            }),
            requestContext,
          );
          expect(await withCookie.json()).toMatchObject({ authenticated: true });
          // A kitshn session works only through a request that kitshn checks.
          const cookieOnly = await environment.handler(
            request("/api/auth/session", { headers: { cookie } }),
            requestContext,
          );
          expect(await cookieOnly.json()).toMatchObject({ authenticated: false });
        }),
      (environment) => Effect.promise(() => environment.dispose()),
    );
  }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
);

it.effect("gives a pairing credential only to a kitshn visitor with a level", () =>
  Effect.gen(function* () {
    const random = yield* SecureRandom.SecureRandom;
    const requestContext = Context.make(SecureRandom.SecureRandom, random).pipe(
      Context.add(ServerSecretStore.ServerSecretStore, unusedSecretStore),
    );
    return yield* Effect.acquireUseRelease(
      Effect.sync(() => HttpRouter.toWebHandler(layerRoutes, { disableLogger: true })),
      (environment) =>
        Effect.promise(async () => {
          const path = "/api/auth/cloudflare-access/pairing-credential";
          const rejected = await environment.handler(
            request(path, { method: "POST" }),
            requestContext,
          );
          expect(rejected.status).toBe(401);
          const pair = (token: string) =>
            environment.handler(
              request(path, { method: "POST", headers: { "cf-access-jwt-assertion": token } }),
              requestContext,
            );
          // A refusal is final for the app. No answer from kitshn, as after sleep, is not.
          const refused = await pair(UNLISTED);
          expect(refused.status).toBe(401);
          expect(await refused.json()).toMatchObject({ reason: "invalid_credential" });
          const notReady = await pair(UNANSWERED);
          expect(notReady.status).toBe(500);
          const page = await environment.handler(
            request("/api/auth/session", { headers: { "cf-access-jwt-assertion": UNANSWERED } }),
            requestContext,
          );
          expect(await page.json()).toMatchObject({ authenticated: false });

          const allowed = ALLOWED;
          const pairing = await environment.handler(
            request(path, { method: "POST", headers: { "cf-access-jwt-assertion": allowed } }),
            requestContext,
          );
          expect(pairing.status).toBe(200);
          const { credential } = (await pairing.json()) as { credential: string };
          expect(credential.startsWith(PAIRING_CREDENTIAL_PREFIX)).toBe(true);
          const exchange = (headers: Record<string, string>) =>
            environment.handler(
              new Request("http://127.0.0.1/api/auth/browser-session", {
                method: "POST",
                headers: { "content-type": "application/json", ...headers },
                body: encodeJson({ credential }),
              }),
              requestContext,
            );
          // A copy spent without the visitor's identity is refused and stays unspent.
          expect((await exchange({})).status).toBe(401);
          expect((await exchange({ "cf-access-jwt-assertion": allowed })).status).toBe(200);
          expect((await exchange({ "cf-access-jwt-assertion": allowed })).status).toBe(401);
        }),
      (environment) => Effect.promise(() => environment.dispose()),
    );
  }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
);

it.effect("binds a peer-link code to its PKCE verifier and its kitshn visitor", () =>
  Effect.gen(function* () {
    const random = yield* SecureRandom.SecureRandom;
    const requestContext = Context.make(SecureRandom.SecureRandom, random).pipe(
      Context.add(ServerSecretStore.ServerSecretStore, unusedSecretStore),
    );
    return yield* Effect.acquireUseRelease(
      Effect.sync(() => HttpRouter.toWebHandler(layerRoutes, { disableLogger: true })),
      (environment) =>
        Effect.promise(async () => {
          const identity = { "cf-access-jwt-assertion": ALLOWED };
          const mint = async (challenge?: string) => {
            const query = challenge === undefined ? "" : `?code_challenge=${challenge}`;
            const response = await environment.handler(
              request(`/api/auth/cloudflare-access/pairing-credential${query}`, {
                method: "POST",
                headers: identity,
              }),
              requestContext,
            );
            expect(response.status).toBe(200);
            return ((await response.json()) as { credential: string }).credential;
          };
          const exchange = (
            credential: string,
            headers: Record<string, string>,
            verifier?: string,
          ) =>
            environment.handler(
              new Request("http://127.0.0.1/oauth/token", {
                method: "POST",
                headers: { "content-type": "application/x-www-form-urlencoded", ...headers },
                body: new URLSearchParams({
                  grant_type: AuthTokenExchangeGrantType,
                  subject_token: credential,
                  subject_token_type: AuthEnvironmentBootstrapTokenType,
                  requested_token_type: AuthAccessTokenType,
                  ...(verifier === undefined ? {} : { code_verifier: verifier }),
                }).toString(),
              }),
              requestContext,
            );

          const verifier = "a".repeat(43);
          // base64url(SHA-256(verifier)), RFC 7636 S256.
          const challenge = "ZtNPunH49FD35FWYhT5Tv8I7vRKQJ8uxMaL0_9eHjNA";
          const bound = await mint(challenge);
          // None of these spends the code: the real caller still can afterwards.
          expect((await exchange(bound, identity)).status).toBe(401);
          expect((await exchange(bound, identity, "b".repeat(43))).status).toBe(401);
          expect((await exchange(bound, {}, verifier)).status).toBe(401);
          const spent = await exchange(bound, identity, verifier);
          expect(spent.status).toBe(200);
          const { access_token } = (await spent.json()) as { access_token: string };
          expect(access_token.startsWith(ACCESS_TOKEN_PREFIX)).toBe(true);
          expect((await exchange(bound, identity, verifier)).status).toBe(401);

          // A peer on an older build sends no challenge and still pairs, through its identity.
          const legacy = await mint();
          expect((await exchange(legacy, {})).status).toBe(401);
          expect((await exchange(legacy, identity)).status).toBe(200);
        }),
      (environment) => Effect.promise(() => environment.dispose()),
    );
  }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
);
