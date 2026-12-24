/**
 * Fork: least-privilege HTTP endpoints for the first-party browser extension.
 * All routes require explicit extension scopes (`extension:read`, `extension:watch`,
 * `extension:settings`) so an extension token never grants access to transcripts, diffs,
 * files, terminals, or arbitrary agent turns.
 */
import {
  type AuthEnvironmentScope,
  AuthExtensionReadScope,
  AuthExtensionSettingsScope,
  AuthExtensionWatchScope,
  authScopeRequiredResponse,
} from "@t3tools/contracts/auth";
import {
  BrowserExtensionError,
  BrowserExtensionMatchBatchRequest,
  BrowserExtensionMatchRequest,
  BrowserExtensionSettingsPatch,
  BrowserExtensionStreamEvent,
  BrowserExtensionWatchRequest,
} from "@t3tools/contracts/forkExtension";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

import * as EnvironmentAuth from "../../auth/EnvironmentAuth.ts";
import * as SessionStore from "../../auth/SessionStore.ts";
import { eventStreamResponse } from "../../eventStreamResponse.ts";
import * as BrowserExtensionService from "./BrowserExtensionService.ts";

const decodeMatchRequest = Schema.decodeUnknownEffect(BrowserExtensionMatchRequest);
const decodeMatchBatchRequest = Schema.decodeUnknownEffect(BrowserExtensionMatchBatchRequest);
const decodeWatchRequest = Schema.decodeUnknownEffect(BrowserExtensionWatchRequest);
const decodeSettingsPatch = Schema.decodeUnknownEffect(BrowserExtensionSettingsPatch);
const encodeStreamEvent = Schema.encodeEffect(Schema.fromJsonString(BrowserExtensionStreamEvent));
const isBrowserExtensionError = Schema.is(BrowserExtensionError);

function jsonError(status: number, body: Record<string, unknown>) {
  return HttpServerResponse.jsonUnsafe(body, { status });
}

function mapExtensionError(error: BrowserExtensionError) {
  const status =
    error.code === "not_found"
      ? 404
      : error.code === "not_linked" || error.code === "invalid"
        ? 400
        : error.code === "forbidden"
          ? 403
          : 503;
  return jsonError(status, { error: error.code, message: error.message });
}

const authenticateWithScope = Effect.fn("BrowserExtensionRoutes.authenticate")(function* (
  auth: EnvironmentAuth.EnvironmentAuth["Service"],
  request: HttpServerRequest.HttpServerRequest,
  requiredScope: AuthEnvironmentScope,
) {
  const session = yield* auth.authenticateHttpRequest(request).pipe(
    Effect.mapError(() =>
      jsonError(401, {
        error: "unauthorized",
        message: "Valid T3 Code authentication is required.",
      }),
    ),
  );
  if (!session.scopes.includes(requiredScope)) {
    const scopeInfo = authScopeRequiredResponse(requiredScope);
    return yield* Effect.fail(
      jsonError(403, {
        code: "insufficient_scope",
        ...scopeInfo,
        message: `Missing required scope: ${requiredScope}`,
      }),
    );
  }
  return session;
});

const makeWithExtensionAuth = (
  auth: EnvironmentAuth.EnvironmentAuth["Service"],
  service: BrowserExtensionService.BrowserExtensionService["Service"],
) =>
  Effect.fn("BrowserExtensionRoutes.withAuth")(
    function* (
      requiredScope: AuthEnvironmentScope,
      handler: (
        request: HttpServerRequest.HttpServerRequest,
        session: EnvironmentAuth.AuthenticatedSession,
        service: BrowserExtensionService.BrowserExtensionService["Service"],
      ) => Effect.Effect<
        HttpServerResponse.HttpServerResponse,
        BrowserExtensionError | HttpServerResponse.HttpServerResponse
      >,
    ) {
      const request = yield* HttpServerRequest.HttpServerRequest;
      const session = yield* authenticateWithScope(auth, request, requiredScope);
      return yield* handler(request, session, service);
    },
    Effect.catch((error) => {
      if (isBrowserExtensionError(error)) {
        return Effect.succeed(mapExtensionError(error));
      }
      return Effect.succeed(error as HttpServerResponse.HttpServerResponse);
    }),
  );

const readJsonBody = Effect.fnUntraced(function* (request: HttpServerRequest.HttpServerRequest) {
  return yield* request.json.pipe(
    Effect.mapError(() =>
      jsonError(400, { error: "invalid_json", message: "Request body must be valid JSON." }),
    ),
  );
});

export const layer = HttpRouter.use((router) =>
  Effect.gen(function* () {
    const auth = yield* EnvironmentAuth.EnvironmentAuth;
    const sessions = yield* SessionStore.SessionStore;
    const service = yield* BrowserExtensionService.BrowserExtensionService;
    const withExtensionAuth = makeWithExtensionAuth(auth, service);

    yield* router.add(
      "GET",
      "/api/extension/bootstrap",
      withExtensionAuth(AuthExtensionReadScope, (request, session, service) =>
        Effect.gen(function* () {
          const url = new URL(request.url, "http://localhost");
          const result = yield* service.bootstrap(session, {
            label: url.searchParams.get("label") ?? undefined,
            browser: url.searchParams.get("browser") ?? undefined,
            version: url.searchParams.get("version") ?? undefined,
          });
          return HttpServerResponse.jsonUnsafe(result);
        }),
      ),
    );

    yield* router.add(
      "POST",
      "/api/extension/threads/match",
      withExtensionAuth(AuthExtensionReadScope, (request, _session, service) =>
        Effect.gen(function* () {
          const raw = yield* readJsonBody(request);
          const payload = yield* decodeMatchRequest(raw).pipe(
            Effect.mapError(() =>
              jsonError(400, { error: "invalid_request", message: "Invalid match request." }),
            ),
          );
          const threads = yield* service.matchThreads(payload);
          return HttpServerResponse.jsonUnsafe({ threads });
        }),
      ),
    );

    yield* router.add(
      "POST",
      "/api/extension/threads/match-batch",
      withExtensionAuth(AuthExtensionReadScope, (request, _session, service) =>
        Effect.gen(function* () {
          const raw = yield* readJsonBody(request);
          const payload = yield* decodeMatchBatchRequest(raw).pipe(
            Effect.mapError(() =>
              jsonError(400, {
                error: "invalid_request",
                message: "Invalid batch match request.",
              }),
            ),
          );
          const matches = yield* service.matchBatch(payload);
          return HttpServerResponse.jsonUnsafe({ matches });
        }),
      ),
    );

    yield* router.add(
      "GET",
      "/api/extension/threads/recent",
      withExtensionAuth(AuthExtensionReadScope, (request, _session, service) =>
        Effect.gen(function* () {
          const url = new URL(request.url, "http://localhost");
          const rawLimit = Number(url.searchParams.get("limit") ?? "30");
          const limit = Number.isFinite(rawLimit) ? Math.trunc(rawLimit) : 30;
          const threads = yield* service.recentThreads({
            search: url.searchParams.get("q") ?? "",
            includeArchived: url.searchParams.get("includeArchived") === "1",
            includeSubagents: url.searchParams.get("includeSubagents") === "1",
            limit,
          });
          return HttpServerResponse.jsonUnsafe({ threads });
        }),
      ),
    );

    yield* router.add(
      "POST",
      "/api/extension/watch",
      withExtensionAuth(AuthExtensionWatchScope, (request, _session, service) =>
        Effect.gen(function* () {
          const raw = yield* readJsonBody(request);
          const payload = yield* decodeWatchRequest(raw).pipe(
            Effect.mapError(() =>
              jsonError(400, { error: "invalid_request", message: "Invalid watch request." }),
            ),
          );
          const result = yield* service.setWatching(payload);
          return HttpServerResponse.jsonUnsafe(result);
        }),
      ),
    );

    yield* router.add(
      "POST",
      "/api/extension/settings",
      withExtensionAuth(AuthExtensionSettingsScope, (request, session, service) =>
        Effect.gen(function* () {
          const raw = yield* readJsonBody(request);
          const patch = yield* decodeSettingsPatch(raw).pipe(
            Effect.mapError(() =>
              jsonError(400, { error: "invalid_request", message: "Invalid settings patch." }),
            ),
          );
          const updated = yield* service.updateSettings(
            session.sessionId,
            patch,
            session.sessionId,
            { allowCreate: true },
          );
          return HttpServerResponse.jsonUnsafe({ settings: updated.settings });
        }),
      ),
    );

    yield* router.add(
      "GET",
      "/api/extension/events",
      withExtensionAuth(AuthExtensionReadScope, (_request, session, service) =>
        Effect.sync(() => {
          const revoked = sessions
            .awaitInvalidation(session.sessionId, session.proofKeyThumbprint)
            .pipe(Effect.ignore);
          const events = service.streamEvents(session.sessionId).pipe(
            Stream.catch(() => Stream.empty),
            Stream.interruptWhen(revoked),
          );
          return eventStreamResponse(events, encodeStreamEvent);
        }),
      ),
    );
  }),
);
