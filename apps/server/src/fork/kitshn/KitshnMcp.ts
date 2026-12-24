import {
  AuthMcpTokenError,
  AuthMcpTokenUnavailable,
  mcpClientScopes,
  type AuthMcpTokenRequest,
} from "@t3tools/contracts/auth";
import { AuthSessionId } from "@t3tools/contracts/baseSchemas";
import {
  KITSHN_APP_ACCESS_TOKEN_PREFIX,
  KITSHN_APP_REFRESH_TOKEN_PREFIX,
} from "@t3tools/contracts/forkCredentialPrefixes";
import type { RuntimeMode } from "@t3tools/contracts/providerPolicy";
import { stableStringify } from "@t3tools/shared/relaySigning";
import { encodeOAuthScope } from "@t3tools/shared/oauthScope";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import type * as HttpServerRequest from "effect/http/HttpServerRequest";

import * as EnvironmentAuth from "../../auth/EnvironmentAuth.ts";
import type { AuthorizationRequest, McpOAuthUrls } from "../../auth/McpOAuth.ts";
import * as PayloadSigner from "../../auth/PayloadSigner.ts";
import * as ServerSecretStore from "../../auth/ServerSecretStore.ts";
import * as SessionStore from "../../auth/SessionStore.ts";
import {
  base64UrlEncode,
  deriveAuthClientMetadata,
  sameResource,
  timingSafeEqualBase64Url,
} from "../../auth/utils.ts";
import * as KitshnConnection from "./KitshnConnection.ts";
import { delegation, modeChoices, modes, snapshot } from "./KitshnMcpGrants.ts";

type Request = HttpServerRequest.HttpServerRequest;
const STORE = "kitshn-mcp-connections";
const CONTINUE = "/oauth/mcp/kitshn-continue";
const BROWSER_TTL = 10 * 60_000;
const ACCESS_TTL = 15 * 60_000;
export const CODE_PREFIX = "kcode.";
const ACCESS_PREFIX = KITSHN_APP_ACCESS_TOKEN_PREFIX;
const REFRESH_PREFIX = KITSHN_APP_REFRESH_TOKEN_PREFIX;
// Tokens issued before the full-word prefixes; they stay valid until they expire or rotate.
const LEGACY_ACCESS_PREFIX = "kaccess.";
const LEGACY_REFRESH_PREFIX = "krefresh.";
export const isAppAccessToken = (token: string) =>
  token.startsWith(ACCESS_PREFIX) || token.startsWith(LEGACY_ACCESS_PREFIX);
export const isAppRefreshToken = (token: string) =>
  token.startsWith(REFRESH_PREFIX) || token.startsWith(LEGACY_REFRESH_PREFIX);
const cookieName = (id: string) => "__Host-t3-mcp-" + id;

const binding = {
  connectionId: Schema.String,
  initiatorId: Schema.String,
  entryPlaceId: Schema.String,
  cardId: Schema.String,
  clientId: Schema.String,
  clientName: Schema.String,
  issuer: Schema.String,
  expires: Schema.Int,
};
const browser = {
  holder: Schema.String,
  redirectUri: Schema.String,
  challenge: Schema.String,
  state: Schema.optionalKey(Schema.String),
  revocations: Schema.Int,
};
const approved = {
  memberId: Schema.NonEmptyString,
  op: Schema.NonEmptyString,
  cardIds: Schema.Array(Schema.NonEmptyString),
  endsAt: Schema.Int,
  manage: Schema.String,
};
const Pending = Schema.TaggedStruct("pending", { ...binding, ...browser });
const Code = Schema.TaggedStruct("code", {
  ...binding,
  ...browser,
  ...approved,
  code: Schema.String,
});
const Active = Schema.TaggedStruct("active", {
  ...binding,
  ...approved,
  sessionId: AuthSessionId,
  access: Schema.String,
  accessExpires: Schema.Int,
  refresh: Schema.String,
});
const Disconnect = Schema.TaggedStruct("disconnect", {
  cardId: Schema.String,
  connectionId: Schema.String,
  entryPlaceId: Schema.String,
  sessionId: Schema.NullOr(AuthSessionId),
});
const Records = Schema.fromJsonString(
  Schema.Array(Schema.Union([Pending, Code, Active, Disconnect])),
);
type RecordOfApp = (typeof Records.Type)[number];
type Active = typeof Active.Type;
const hasGrant = (
  table: NonNullable<Effect.Success<ReturnType<typeof snapshot>>>,
  row: Active | typeof Code.Type,
  now: number,
) =>
  table.cardId === row.cardId &&
  table.placeId === row.entryPlaceId &&
  row.endsAt > now &&
  table.grants.some(
    (g) =>
      g.connectionId === row.connectionId &&
      g.entryPlaceId === row.entryPlaceId &&
      g.memberId === row.memberId &&
      g.op === row.op &&
      modes.some((mode) => mode.op === g.op && mode.level === g.level) &&
      row.cardIds.includes(g.cardId) &&
      (g.endsAt === null || g.endsAt > now),
  );
const decode = Schema.decodeUnknownEffect(Records);
const encode = Schema.encodeEffect(Records);
const decodeUrl = Schema.decodeUnknownEffect(Schema.Struct({ url: Schema.String }));
const decodeStatus = Schema.decodeUnknownEffect(
  Schema.Struct({
    state: Schema.Literals(["pending", "approved", "denied", "expired", "revoked"]),
    memberId: Schema.NullOr(Schema.String),
    op: Schema.NullOr(Schema.String),
    endsAt: Schema.NullOr(Schema.Int),
    cardIds: Schema.Array(Schema.String),
    url: Schema.String,
  }),
);
const decodeDisconnected = Schema.decodeUnknownEffect(Schema.Struct({ ok: Schema.Literal(true) }));
const problem = (message: string) => new KitshnConnection.KitshnRequestError({ message });
const unavailable = () =>
  problem(
    "Kitshn could not verify this connection. Check the T3 Card and update the daemon, then try again.",
  );
const isKitshnError = Schema.is(KitshnConnection.KitshnRequestError);
const changed = (error: unknown) => isKitshnError(error) && error.code === "connection-changed";
const invalidCredential = Schema.is(
  Schema.Union([AuthMcpTokenError, EnvironmentAuth.ServerAuthInvalidCredentialError]),
);
const retryLater = () =>
  new AuthMcpTokenUnavailable({
    error: "temporarily_unavailable",
    error_description: "Kitshn access is paused or unavailable. Retry this request later.",
  });
const invalidGrant = () =>
  new AuthMcpTokenError({
    error: "invalid_grant",
    error_description: "The connection is invalid or expired. Connect the app again.",
  });
const safeUrl = (value: string) => {
  const url = URL.parse(value);
  return url?.protocol === "https:" && !url.username && !url.password
    ? Effect.succeed(url.href)
    : Effect.fail(unavailable());
};
const idOf = ({ cardId, connectionId }: RecordOfApp) => ({ cardId, connectionId });
const make = Effect.gen(function* () {
  const kitshn = yield* KitshnConnection.KitshnConnection;
  const secrets = yield* ServerSecretStore.ServerSecretStore;
  const sessions = yield* SessionStore.SessionStore;
  const auth = yield* EnvironmentAuth.EnvironmentAuth;
  const random = yield* SecureRandom.SecureRandom;
  const digest = yield* Digest.Digest;
  const signer = yield* PayloadSigner.make("kitshn-mcp-refresh");
  // Signed family membership lets us detect reuse without keeping every old digest.
  const refreshFamily = Effect.fn("KitshnMcp.refreshFamily")(function* (raw: string) {
    const body = raw.startsWith(REFRESH_PREFIX)
      ? raw.slice(REFRESH_PREFIX.length)
      : raw.startsWith(LEGACY_REFRESH_PREFIX)
        ? raw.slice(LEGACY_REFRESH_PREFIX.length)
        : undefined;
    const [id, nonce, signature, extra] = body?.split(".") ?? [];
    if (!id || !nonce || !signature || extra !== undefined) return;
    if (yield* signer.verify(id + "." + nonce, signature)) return id;
  });
  const lock = yield* Semaphore.make(1);
  const secret = random.randomBytes(32).pipe(Effect.map(base64UrlEncode));
  const hash = (text: string) =>
    digest
      .digest(Digest.sha256, new TextEncoder().encode(text))
      .pipe(Effect.map(base64UrlEncode), Effect.orDie);
  const read = Effect.gen(function* () {
    const data = yield* secrets.get(STORE);
    return Option.isNone(data) ? [] : yield* decode(new TextDecoder().decode(data.value));
  }).pipe(Effect.mapError(unavailable));
  // The caller holds the store lock across lookup and replacement.
  const replace = Effect.fn("KitshnMcp.replace")(function* (
    values: readonly RecordOfApp[],
    id: string,
    next?: RecordOfApp,
  ) {
    const kept = values.filter((row) => row.connectionId !== id);
    if (next) kept.push(next);
    const encoded = yield* encode(kept);
    yield* secrets.set(STORE, new TextEncoder().encode(encoded));
  });
  const update = (previous: RecordOfApp | undefined, next?: RecordOfApp) =>
    lock.withPermit(
      Effect.gen(function* () {
        const values = yield* read;
        const id = previous?.connectionId ?? next!.connectionId;
        const found = values.find((row) => row.connectionId === id);
        if (stableStringify(found ?? null) !== stableStringify(previous ?? null))
          return yield* new KitshnConnection.KitshnRequestError({
            code: "connection-changed",
            message: "This request already changed. Return to the app.",
          });
        yield* replace(values, id, next).pipe(Effect.mapError(unavailable));
      }).pipe(Effect.uninterruptible),
    );
  const call = (op: string, input: unknown) =>
    kitshn
      .request({ type: "call-op", op, input })
      .pipe(Effect.timeout("15 seconds"), Effect.mapError(unavailable));
  // An address that kitshn never served, such as localhost, does not wait for the daemon.
  const enabled = Effect.fn("KitshnMcp.enabled")(function* (origin: string) {
    if (!(yield* kitshn.ownsOrigin(origin)) || !(yield* kitshn.confirmed)) return false;
    return (yield* kitshn.acceptedOrigins).includes(origin);
  });
  // A standalone T3 can also sit behind Access. With Kitshn attached, refuse
  // an unconfirmed tunnel instead of offering the standalone approval there.
  const handles = kitshn.ownsOrigin;
  const person = Effect.fn("KitshnMcp.person")(function* (request: Request, issuer: string) {
    const token = request.headers["cf-access-jwt-assertion"];
    // `enabled` waits for a restarted daemon, so it comes before each read of the connection.
    if (!token || !(yield* enabled(issuer))) return yield* unavailable();
    const cardId = yield* kitshn.appCardId;
    const entryPlaceId = (yield* kitshn.current)?.registered.machineId;
    if (!cardId || !entryPlaceId) return yield* unavailable();
    const epoch = yield* kitshn.grantsEpoch;
    const { allowed, visitor } = yield* kitshn
      .request({
        type: "check",
        cardId,
        level: "view",
        headers: { "cf-access-jwt-assertion": token },
      })
      .pipe(Effect.mapError(unavailable));
    if (
      !allowed ||
      visitor?.verifier !== "person" ||
      !visitor.leafId ||
      epoch !== (yield* kitshn.grantsEpoch)
    )
      return yield* unavailable();
    return { initiatorId: visitor.leafId, cardId, entryPlaceId };
  });
  const start = Effect.fn("KitshnMcp.start")(function* (
    request: Request,
    approval: AuthorizationRequest,
    ceiling: RuntimeMode | undefined,
  ) {
    const { issuer, client, redirectUri, codeChallenge, state } = approval;
    const owner = yield* person(request, issuer);
    const table = yield* snapshot(kitshn);
    if (
      !table ||
      table.paused ||
      table.cardId !== owner.cardId ||
      table.placeId !== owner.entryPlaceId ||
      client.peerLink
    )
      return yield* unavailable();
    const connectionId = yield* random.uuidV4().pipe(Effect.orDie);
    const cookie = yield* secret;
    const expires = (yield* Clock.currentTimeMillis) + BROWSER_TTL;
    const record: typeof Pending.Type = {
      _tag: "pending",
      ...owner,
      connectionId,
      issuer,
      clientId: client.clientId,
      clientName: client.name,
      redirectUri,
      challenge: codeChallenge,
      holder: yield* hash(cookie),
      expires,
      revocations: yield* auth.otherSessionRevocationCount,
      ...(state === undefined ? {} : { state: Redacted.value(state) }),
    };
    yield* update(undefined, record);
    const { url } = yield* call("client.propose", {
      cardId: owner.cardId,
      initiatorId: owner.initiatorId,
      connectionId,
      clientName: client.name,
      redirectHost: new URL(redirectUri).hostname,
      returnHost: new URL(issuer).hostname,
      returnPath: CONTINUE,
      modes: modeChoices(ceiling),
    }).pipe(Effect.flatMap(decodeUrl), Effect.mapError(unavailable));
    return { url: yield* safeUrl(url), cookieName: cookieName(connectionId), cookie, expires };
  });
  const resume = Effect.fn("KitshnMcp.resume")(function* (
    request: Request,
    issuer: string,
    connectionId: string,
  ) {
    const row = (yield* read).find((r) => r.connectionId === connectionId);
    const cookie = request.cookies[cookieName(connectionId)];
    const now = yield* Clock.currentTimeMillis;
    if (
      !row ||
      (row._tag !== "pending" && row._tag !== "code") ||
      !cookie ||
      row.issuer !== issuer ||
      row.expires <= now ||
      !timingSafeEqualBase64Url(row.holder, yield* hash(cookie))
    )
      return yield* problem(
        "Open the original sign-in in the same browser. This request expired or ended.",
      );
    const owner = yield* person(request, issuer);
    if (
      owner.initiatorId !== row.initiatorId ||
      owner.entryPlaceId !== row.entryPlaceId ||
      owner.cardId !== row.cardId
    )
      return yield* unavailable();
    const result = yield* call("client.status", idOf(row)).pipe(
      Effect.flatMap(decodeStatus),
      Effect.mapError(unavailable),
    );
    const redirect = new URL(row.redirectUri);
    if (row.state !== undefined) redirect.searchParams.set("state", row.state);
    redirect.searchParams.set("iss", issuer);
    if (result.state === "pending") return { pending: yield* safeUrl(result.url) } as const;
    if (result.state !== "approved") {
      yield* update(row);
      redirect.searchParams.set("error", "access_denied");
    } else {
      const { op, memberId, cardIds } = result;
      if (!memberId || !op || !modes.some((m) => m.op === op) || !cardIds.length)
        return yield* unavailable();
      const endsAt = result.endsAt ?? Number.MAX_SAFE_INTEGER;
      const nowMs = yield* Clock.currentTimeMillis;
      if (Math.min(endsAt, row.expires) <= nowMs) return yield* problem("The approval expired.");
      // The consent can arrive before the matching policy reaches this machine.
      const grant = yield* delegation(
        kitshn,
        { connectionId, memberId, entryPlaceId: row.entryPlaceId, op },
        { cardId: row.cardId, cardIds, endsAt, valid: Effect.succeed(true) },
      );
      if (!grant || grant.paused) return { waiting: yield* safeUrl(result.url) } as const;
      // A repeat redirect in this browser reproduces the same code without storing it.
      const code = CODE_PREFIX + (yield* hash(CODE_PREFIX + connectionId + "." + cookie));
      if (row._tag === "pending")
        yield* update(row, {
          ...row,
          _tag: "code",
          code: yield* hash(code),
          memberId,
          op,
          cardIds,
          endsAt,
          manage: yield* safeUrl(result.url),
          expires: Math.min(endsAt, row.expires, nowMs + 60_000),
        });
      redirect.searchParams.set("code", code);
    }
    return { url: redirect.href } as const;
  });
  const live = (row: Active) =>
    delegation(
      kitshn,
      {
        memberId: row.memberId,
        entryPlaceId: row.entryPlaceId,
        op: row.op,
        connectionId: row.connectionId,
      },
      {
        cardId: row.cardId,
        cardIds: row.cardIds,
        endsAt: Math.min(row.expires, row.endsAt, row.accessExpires),
        valid: Effect.gen(function* () {
          if (!(yield* enabled(row.issuer))) return false;
          return (
            (yield* sessions.isActive(row.sessionId)) &&
            (yield* read).some((r) => r._tag === "active" && r.access === row.access)
          );
        }).pipe(Effect.orElseSucceed(() => false)),
      },
    );
  const authenticate = Effect.fn("KitshnMcp.authenticate")(
    function* (token: string, issuer: string) {
      const access = yield* hash(token);
      const row = (yield* read).find(
        (r): r is Active => r._tag === "active" && r.access === access && r.issuer === issuer,
      );
      if (!row) return;
      const granted = yield* live(row);
      if (!granted) return;
      return {
        sessionId: row.sessionId,
        label: row.clientName,
        access: granted.access,
        peerLink: false,
        delegation: granted,
      };
    },
    Effect.orElseSucceed(() => undefined),
  );
  const exchange = Effect.fn("KitshnMcp.exchange")(
    function* (
      request: Request,
      urls: McpOAuthUrls,
      token: AuthMcpTokenRequest,
      pkce: (verifier: string, challenge: string) => Effect.Effect<boolean>,
    ) {
      const refresh = token.grant_type === "refresh_token";
      const value = refresh ? token.refresh_token : token.code;
      if (!value) return yield* invalidGrant();
      const raw = Redacted.value(value);
      const hashed = yield* hash(raw);
      const family = refresh ? yield* refreshFamily(raw) : undefined;
      if (refresh && !family) return yield* invalidGrant();
      const row = (yield* read).find((r): r is Active | typeof Code.Type =>
        refresh
          ? r._tag === "active" && r.connectionId === family
          : r._tag === "code" && timingSafeEqualBase64Url(r.code, hashed),
      );
      if (!row || row.expires <= (yield* Clock.currentTimeMillis)) return yield* invalidGrant();
      if (
        row.issuer !== urls.issuer ||
        row.clientId !== token.client_id ||
        !sameResource(urls, token.resource) ||
        (row._tag === "code" &&
          (row.redirectUri !== token.redirect_uri ||
            !token.code_verifier ||
            !(yield* pkce(Redacted.value(token.code_verifier), row.challenge))))
      ) {
        if (row._tag === "code") yield* withdraw(row);
        return yield* invalidGrant();
      }
      if (row._tag === "active" && !timingSafeEqualBase64Url(row.refresh, hashed)) {
        yield* revoke(raw);
        return yield* invalidGrant();
      }
      if (!(yield* enabled(row.issuer))) return yield* retryLater();
      if (row._tag === "active" && !(yield* sessions.isActive(row.sessionId)))
        return yield* invalidGrant();
      const granted = yield* delegation(kitshn, row, {
        cardId: row.cardId,
        endsAt: row.endsAt,
        cardIds: row.cardIds,
        valid: Effect.succeed(true),
      });
      const now = yield* Clock.currentTimeMillis;
      if (now >= row.expires) return yield* invalidGrant();
      if (!granted || granted.paused) {
        const table = yield* snapshot(kitshn);
        if (!table || table.paused || hasGrant(table, row, now)) return yield* retryLater();
        return yield* invalidGrant();
      }
      const payload = row.connectionId + "." + (yield* secret);
      const refresh_token = REFRESH_PREFIX + payload + "." + (yield* signer.sign(payload));
      const issued =
        row._tag === "active"
          ? undefined
          : yield* auth.issueMcpClientSession({
              label: row.clientName,
              access: granted.access,
              peerLink: false,
              client: deriveAuthClientMetadata({ request }),
              approvedAtRevocationCount: row.revocations,
            });
      const sessionId = row._tag === "active" ? row.sessionId : issued!.sessionId;
      // Only a successful refresh of a live grant can renew this app session.
      // Keep the same revocable session id and never move the original Wire deadline.
      let expires = Math.min(row.endsAt, issued?.expiresAt.epochMilliseconds ?? row.expires);
      if (row._tag === "active" && row.expires < row.endsAt) {
        const deadline = Math.min(
          row.endsAt,
          now + Duration.toMillis(EnvironmentAuth.MCP_CLIENT_SESSION_TTL),
        );
        const extended = yield* sessions.extend(
          sessionId,
          DateTime.makeUnsafe(deadline),
          Duration.days(1),
        );
        if (Option.isNone(extended)) return yield* invalidGrant();
        expires = Math.min(row.endsAt, extended.value.epochMilliseconds);
      }
      const accessExpires = Math.min(expires, now + ACCESS_TTL);
      const access_token = ACCESS_PREFIX + (yield* secret);
      const {
        entryPlaceId,
        cardId,
        connectionId,
        initiatorId,
        issuer,
        clientId,
        clientName,
        memberId,
        op,
        cardIds,
        endsAt,
        manage,
      } = row;
      yield* update(row, {
        _tag: "active",
        entryPlaceId,
        cardId,
        connectionId,
        initiatorId,
        issuer,
        clientId,
        clientName,
        memberId,
        op,
        cardIds,
        endsAt,
        manage,
        expires,
        sessionId,
        accessExpires,
        access: yield* hash(access_token),
        refresh: yield* hash(refresh_token),
      }).pipe(
        Effect.onError(() =>
          issued ? auth.revokeSession(issued.sessionId).pipe(Effect.ignore) : Effect.void,
        ),
        // Only another redemption can leave this family active after a conflict.
        // Withdrawal and cleanup already retired it, so revoke is then a no-op.
        Effect.tapError((error) => (refresh && changed(error) ? revoke(raw) : Effect.void)),
      );
      return {
        access_token,
        refresh_token,
        expires_in: Math.floor((accessExpires - now) / 1000),
        token_type: "Bearer" as const,
        scope: encodeOAuthScope(mcpClientScopes(granted.access)),
      };
    },
    Effect.mapError((error) =>
      changed(error) || invalidCredential(error) ? invalidGrant() : retryLater(),
    ),
  );
  const disconnect = Effect.fn("KitshnMcp.disconnect")(function* (row: typeof Disconnect.Type) {
    if (row.sessionId !== null) yield* auth.revokeSession(row.sessionId);
    yield* kitshn.request({ type: "call-op", op: "client.disconnect", input: idOf(row) }).pipe(
      Effect.catchIf(
        (e) => e.code === "not-found",
        () => Effect.succeed({ ok: true }),
      ),
      Effect.timeout("15 seconds"),
      Effect.flatMap(decodeDisconnected),
    );
    yield* update(row);
  });
  const withdrawal = (
    row: Exclude<RecordOfApp, typeof Disconnect.Type>,
  ): typeof Disconnect.Type => ({
    _tag: "disconnect",
    ...idOf(row),
    entryPlaceId: row.entryPlaceId,
    sessionId: row._tag === "active" ? row.sessionId : null,
  });
  const revoke = Effect.fn("KitshnMcp.revoke")(function* (token: string) {
    const key = yield* hash(token);
    const family = yield* refreshFamily(token).pipe(Effect.mapError(unavailable));
    const pending = yield* lock.withPermit(
      Effect.gen(function* () {
        const values = yield* read;
        const row = values.find(
          (r): r is Active =>
            r._tag === "active" && (r.access === key || r.connectionId === family),
        );
        if (!row) return;
        const next = withdrawal(row);
        yield* replace(values, row.connectionId, next);
        return next;
      }).pipe(Effect.mapError(unavailable), Effect.uninterruptible),
    );
    if (pending) yield* disconnect(pending).pipe(Effect.ignore);
  });
  const withdraw = Effect.fn("KitshnMcp.withdraw")(function* (
    row: Active | typeof Code.Type | typeof Pending.Type,
  ) {
    const next = withdrawal(row);
    yield* update(row, next);
    yield* disconnect(next).pipe(Effect.ignore);
  });
  // A local sign-out also ends the grant. Retry interrupted withdrawals after a restart.
  yield* Effect.gen(function* () {
    const cardId = yield* kitshn.appCardId;
    const live = yield* kitshn.current;
    if (!cardId || !live) return;
    const now = yield* Clock.currentTimeMillis;
    for (const row of yield* read) {
      if (row.cardId !== cardId || row.entryPlaceId !== live.registered.machineId) continue;
      if (row._tag === "disconnect") yield* disconnect(row).pipe(Effect.ignore);
      // Consent can commit even if the browser never returns or the code is never spent.
      else if (
        now >= row.expires ||
        (row._tag === "active" && !(yield* sessions.isActive(row.sessionId)))
      )
        yield* withdraw(row).pipe(Effect.ignore);
    }
  }).pipe(Effect.ignore, Effect.repeat(Schedule.spaced("30 seconds")), Effect.forkScoped);
  const apps = Effect.fn("KitshnMcp.apps")(function* (request: Request, issuer: string) {
    const owner = yield* person(request, issuer);
    const now = yield* Clock.currentTimeMillis;
    const origins = yield* kitshn.acceptedOrigins;
    const origin = yield* kitshn.mcpOrigin;
    const records = (yield* read).filter(
      (r): r is Active =>
        r._tag === "active" &&
        r.entryPlaceId === owner.entryPlaceId &&
        r.cardId === owner.cardId &&
        r.initiatorId === owner.initiatorId &&
        r.expires > now,
    );
    const table = yield* snapshot(kitshn);
    if (!table) return yield* unavailable();
    const clients = yield* Effect.filter(records, (r) => sessions.isActive(r.sessionId)).pipe(
      Effect.mapError(unavailable),
    );
    return {
      endpoint: origin && origins.includes(origin) ? origin + "/mcp" : null,
      clients: clients
        .filter((r) => hasGrant(table, r, now))
        .map((r) => ({
          name: r.clientName,
          url: r.manage,
          expires: r.expires,
          mode: modes.find((m) => m.op === r.op)?.label ?? "Unavailable",
        })),
    };
  });
  return { enabled, handles, start, resume, exchange, authenticate, revoke, apps };
});
export class KitshnMcp extends Context.Service<KitshnMcp, Effect.Success<typeof make>>()(
  "t3/fork/kitshn/KitshnMcp",
) {}
export const layer = Layer.effect(KitshnMcp, make);
