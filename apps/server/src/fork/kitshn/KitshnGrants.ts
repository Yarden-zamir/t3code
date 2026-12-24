/**
 * Fork: kitshn access for requests that carry an Access token. The daemon verifies the token and
 * answers from the grant table of this server's T3 card (`check`); T3 never reads the token.
 * Requests without a token keep T3's own auth, and without kitshn the server behaves as upstream.
 */
// oxlint-disable-next-line effecttsgo/node-builtin-import -- The cache key is a sync hash of the headers.
import * as NodeCrypto from "node:crypto";

import { AuthSessionId } from "@t3tools/contracts/baseSchemas";
import type { AuthEnvironmentScope } from "@t3tools/contracts/auth";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import type * as HttpServerRequest from "effect/http/HttpServerRequest";

import * as SessionStore from "../../auth/SessionStore.ts";
import * as ServerConfig from "../../config.ts";
import { isMachineSubject } from "../machineMap/machineAccess.ts";
import { displayName } from "./displayName.ts";
import * as KitshnConnection from "./KitshnConnection.ts";
import { APP_RESOURCE_ID, appLevelOf, peerOriginsOf, sessionAllowed } from "./kitshnGrantRules.ts";

/** The subject of a session that a person or device got through an app card level. */
export const KITSHN_SESSION_SUBJECT_PREFIX = "kitshn:";
/** A session that exists only through kitshn: a person or device, or another machine. */
export const isGrantSubject = (subject: string) =>
  subject.startsWith(KITSHN_SESSION_SUBJECT_PREFIX) || isMachineSubject(subject);

/** The header of the Access token, the only identity that the daemon verifies. */
const ACCESS_TOKEN_HEADER = "cf-access-jwt-assertion";
/** The levels that `check` tries, highest first: the first that it allows is the visitor's. */
const LEVELS_HIGHEST_FIRST = ["control", "use", "view"] as const;
// A refusal can end without `grants-changed`, for example when the Access keys rotate.
const REFUSAL_LIFETIME = Duration.minutes(1);
/**
 * An answer holds until `grants-changed` or this long. Known limit: `check` names no end of the
 * Access token, so an open WebSocket keeps its level until then. Revisit when it does.
 */
const VISITOR_LIFETIME = Duration.hours(24);
const REVOKE_RETRY = Duration.seconds(30);
// Only sessions and visitors of kitshn are kept, so the caps are a safety net.
const TRACKED_SESSIONS_LIMIT = 1000;
const CACHED_VISITORS_LIMIT = 1000;

/** This machine on the kitshn map: its `place` card and its title, from the `register` answer. */
export const KitshnMachine = Schema.Struct({
  id: Schema.String,
  name: Schema.NullOr(Schema.String),
});
export type KitshnMachine = typeof KitshnMachine.Type;

const Saved = Schema.Struct({
  pendingRevocations: Schema.Array(AuthSessionId),
  machine: Schema.NullOr(KitshnMachine),
});
type Saved = typeof Saved.Type;
const SavedJson = Schema.fromJsonString(Saved);
const decodeSaved = Schema.decodeUnknownEffect(SavedJson);
const encodeSaved = Schema.encodeEffect(SavedJson);

/** Who a request with an identity is, by kitshn's `check`, and until when the answer holds. */
export interface AccessVisitor {
  readonly key: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly subject: {
    readonly type: "person" | "device" | "machine";
    readonly id: string;
    readonly name: string | null;
  };
  /** The T3 level on the app card, by `APP_RESOURCE_ID`; empty when the visitor holds none. */
  readonly levels: Readonly<Record<string, string>>;
  /** Path A: the subject is a machine with `control` here, which a raw shell needs. */
  readonly exec: boolean;
  readonly until: number;
}

/** Why kitshn gives a request with a token no visitor. */
export type CheckRefusal =
  /** No daemon or no app card answered. */
  | "unavailable"
  /** The daemon found no valid Access token. */
  | "invalid";

export type VisitorResult =
  /** The request names no one: T3's own auth decides. */
  | { readonly _tag: "anonymous" }
  /** `unavailable`: no daemon answered or it could not verify, so no new session (fail closed). */
  | { readonly _tag: "refused"; readonly code: CheckRefusal }
  | { readonly _tag: "visitor"; readonly visitor: AccessVisitor };

type Cached =
  /** A refusal holds a short time, so refused requests do not each ask the daemon. */
  | { readonly _tag: "refused"; readonly code: CheckRefusal; readonly until: number }
  | { readonly _tag: "visitor"; readonly visitor: AccessVisitor };

interface Tracked {
  readonly key: string;
  readonly scopes: ReadonlyArray<AuthEnvironmentScope>;
}

export class KitshnGrants extends Context.Service<
  KitshnGrants,
  {
    /** This server registered with kitshn once (K-704); saved across a restart. */
    readonly active: Effect.Effect<boolean>;
    readonly visitor: (
      request: HttpServerRequest.HttpServerRequest,
    ) => Effect.Effect<VisitorResult>;
    /**
     * True when the session holds no scope above the app level of the visitor. A grant
     * session that passes is tracked, so it ends when its visitor loses that level.
     */
    readonly allowsSession: (
      visitor: AccessVisitor,
      session: {
        readonly sessionId: AuthSessionId;
        readonly subject: string;
        readonly scopes: ReadonlyArray<AuthEnvironmentScope>;
      },
    ) => Effect.Effect<boolean>;
    /**
     * Completes when the visitor's latest answer no longer passes `allowed`: after a re-check on
     * `grants-changed`, or at its `until`.
     */
    readonly awaitLoss: (
      visitor: AccessVisitor,
      allowed: (latest: AccessVisitor) => boolean,
    ) => Effect.Effect<void>;
    /** Path A: a machine session of `machineId` holds `control` here now, which a raw shell needs. */
    readonly machineMayExec: (machineId: string) => Effect.Effect<boolean>;
    /** This machine, from the last `register` answer; saved, so it holds across a restart. */
    readonly machine: Effect.Effect<KitshnMachine | null>;
    /** MM-1311: true for the origin of a linked machine's app. Sync: each request reads it. */
    readonly trustsPeerOrigin: (origin: string) => boolean;
    /** MM-1311: the trusted peer origins, sorted, for the server config of the clients. */
    readonly peerOrigins: () => ReadonlyArray<string>;
  }
>()("t3/fork/kitshn/KitshnGrants") {}

/**
 * The identity decides every request that carries one, the sessions of other machines too.
 * A grant session needs such a request every time, so it stops working without the identity.
 */
export const kitshnAllowsSession = (
  grants: Option.Option<KitshnGrants["Service"]>,
  request: HttpServerRequest.HttpServerRequest,
  session: {
    readonly sessionId: AuthSessionId;
    readonly subject: string;
    readonly scopes: ReadonlyArray<AuthEnvironmentScope>;
  },
): Effect.Effect<boolean> =>
  Option.isNone(grants)
    ? Effect.succeed(true)
    : grants.value.visitor(request).pipe(
        Effect.flatMap((result) => {
          switch (result._tag) {
            case "anonymous":
              return Effect.succeed(!isGrantSubject(session.subject));
            case "refused":
              return Effect.succeed(false);
            case "visitor":
              return grants.value.allowsSession(result.visitor, session);
          }
        }),
      );

/** The answer of one `check` round, before its refusal gets an `until`. */
type CheckAnswer =
  | Extract<Cached, { readonly _tag: "visitor" }>
  | { readonly _tag: "refused"; readonly code: CheckRefusal };
const INVALID: CheckAnswer = { _tag: "refused", code: "invalid" };

/** The cache key of a set of identity headers: one hash, so no token sits in a map key. */
const keyOf = (headers: Readonly<Record<string, string>>) =>
  NodeCrypto.createHash("sha256")
    .update(JSON.stringify(Object.entries(headers).toSorted(([a], [b]) => a.localeCompare(b))))
    .digest("hex")
    .slice(0, 48);

const SUBJECT_TYPES = { person: "person", token: "device", place: "machine" } as const;

const make = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const sessions = yield* SessionStore.SessionStore;
  const kitshn = yield* KitshnConnection.KitshnConnection;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const statePath = path.join(config.stateDir, "kitshn-grants.json");

  // A missing file starts with no machine. A broken one does the same and says why.
  const loaded: Saved = yield* fileSystem.readFileString(statePath).pipe(
    Effect.flatMap(decodeSaved),
    Effect.catch((cause) =>
      fileSystem.exists(statePath).pipe(
        Effect.orElseSucceed(() => false),
        Effect.flatMap((exists) =>
          exists
            ? Effect.logWarning("kitshn grants: the saved file is unreadable.", {
                cause: String(cause),
              })
            : Effect.void,
        ),
        Effect.as({ pendingRevocations: [], machine: null }),
      ),
    ),
  );
  const pending = new Set<AuthSessionId>(loaded.pendingRevocations);
  let machine = loaded.machine;
  let peerOrigins: ReadonlySet<string> = new Set();
  const cache = new Map<string, Cached>();
  const tracked = new Map<AuthSessionId, Tracked>();
  // Each re-check bumps it, so `awaitLoss` reads the cache again.
  const generation = yield* SubscriptionRef.make(0);
  const writes = yield* Semaphore.make(1);

  const save = writes.withPermits(1)(
    Effect.suspend(() => encodeSaved({ pendingRevocations: [...pending], machine })).pipe(
      Effect.flatMap((contents) => writeFileStringAtomically({ filePath: statePath, contents })),
      Effect.provideService(FileSystem.FileSystem, fileSystem),
      Effect.provideService(Path.Path, path),
      Effect.catch((cause) =>
        Effect.logWarning("kitshn grants: could not save the file.", { cause: String(cause) }),
      ),
    ),
  );

  const remember = (key: string, entry: Cached) => {
    cache.delete(key);
    cache.set(key, entry);
    if (cache.size > CACHED_VISITORS_LIMIT) cache.delete(cache.keys().next().value!);
  };

  const identityOf = (request: HttpServerRequest.HttpServerRequest) => {
    const value = request.headers[ACCESS_TOKEN_HEADER];
    return typeof value === "string" && value.length > 0 ? { [ACCESS_TOKEN_HEADER]: value } : {};
  };

  /**
   * The visitor of a token on the app card: `check` at each level from the highest down, so the
   * first allowed level is the visitor's. None when the daemon or the app card is missing.
   */
  const check = Effect.fn("KitshnGrants.check")(function* (
    key: string,
    headers: Readonly<Record<string, string>>,
  ) {
    const cardId = yield* kitshn.appCardId;
    if (cardId === null) return Option.none<CheckAnswer>();
    const nowMs = yield* Clock.currentTimeMillis;
    let visitor: KitshnConnection.Visitor | null = null;
    let granted: KitshnConnection.Level | null = null;
    for (const level of LEVELS_HIGHEST_FIRST) {
      const answer = yield* kitshn
        .request({ type: "check", cardId, level, headers })
        .pipe(Effect.option);
      if (Option.isNone(answer)) return Option.none<CheckAnswer>();
      visitor = answer.value.visitor;
      if (visitor === null) return Option.some<CheckAnswer>(INVALID);
      if (answer.value.allowed) {
        granted = level;
        break;
      }
    }
    if (visitor === null) return Option.some<CheckAnswer>(INVALID);
    return Option.some<CheckAnswer>({
      _tag: "visitor",
      visitor: {
        key,
        headers,
        subject: {
          type: SUBJECT_TYPES[visitor.verifier],
          id: visitor.externalId,
          name:
            displayName(visitor.displayName, visitor.externalId) ??
            (visitor.verifier === "person" && visitor.externalId.includes("@")
              ? visitor.externalId
              : null),
        },
        levels: granted === null ? {} : { [APP_RESOURCE_ID]: appLevelOf(granted) },
        exec: visitor.verifier === "place" && granted === "control",
        until: nowMs + Duration.toMillis(VISITOR_LIFETIME),
      },
    });
  });

  const visitor: KitshnGrants["Service"]["visitor"] = Effect.fn("KitshnGrants.visitor")(
    function* (request) {
      const headers = identityOf(request);
      if (Object.keys(headers).length === 0) return { _tag: "anonymous" } as const;
      const key = keyOf(headers);
      const nowMs = yield* Clock.currentTimeMillis;
      const cached = cache.get(key);
      if (cached !== undefined) {
        const until = cached._tag === "visitor" ? cached.visitor.until : cached.until;
        if (until > nowMs) {
          return cached._tag === "refused"
            ? ({ _tag: "refused", code: cached.code } as const)
            : cached;
        }
        cache.delete(key);
      }
      const sentAt = yield* kitshn.grantsEpoch;
      const answer = yield* check(key, headers);
      if (Option.isNone(answer)) return { _tag: "refused", code: "unavailable" } as const;
      // The grants changed while this check ran: its answer can be older than a re-check's.
      if ((yield* kitshn.grantsEpoch) !== sentAt) return yield* visitor(request);
      const next = answer.value;
      if (next._tag === "refused") {
        remember(key, { ...next, until: nowMs + Duration.toMillis(REFUSAL_LIFETIME) });
        return next;
      }
      remember(key, next);
      return next;
    },
  );

  const allowsSession: KitshnGrants["Service"]["allowsSession"] = (current, session) =>
    Effect.sync(() => {
      const allowed = sessionAllowed(session, current.levels);
      if (allowed && isGrantSubject(session.subject)) {
        tracked.delete(session.sessionId);
        tracked.set(session.sessionId, { key: current.key, scopes: session.scopes });
        if (tracked.size > TRACKED_SESSIONS_LIMIT) tracked.delete(tracked.keys().next().value!);
      }
      return allowed;
    });

  /** The latest answer of a visitor's key, or null once it no longer names a live visitor. */
  const latest = (key: string, nowMs: number): AccessVisitor | null => {
    const cached = cache.get(key);
    return cached?._tag === "visitor" && cached.visitor.until > nowMs ? cached.visitor : null;
  };

  const awaitLoss: KitshnGrants["Service"]["awaitLoss"] = (current, allowed) =>
    Effect.raceFirst(
      SubscriptionRef.changes(generation).pipe(
        Stream.mapEffect(() =>
          Clock.currentTimeMillis.pipe(Effect.map((nowMs) => latest(current.key, nowMs))),
        ),
        Stream.filter((now) => now === null || !allowed(now)),
        Stream.runHead,
        Effect.asVoid,
      ),
      Clock.currentTimeMillis.pipe(
        Effect.flatMap((nowMs) =>
          Effect.sleep(Duration.millis(Math.max(0, current.until - nowMs))),
        ),
      ),
    );

  /** K-706 rule 7, MM-1306: revocations wait on disk until the session store took them. */
  const revokePending = Effect.gen(function* () {
    for (const sessionId of pending) {
      const done = yield* sessions.revoke(sessionId).pipe(
        Effect.as(true),
        Effect.catch((cause) =>
          Effect.logWarning("kitshn grants: a session revocation failed; it runs again.", {
            cause: String(cause),
          }).pipe(Effect.as(false)),
        ),
      );
      if (done) pending.delete(sessionId);
    }
    yield* save;
  });

  /**
   * `grants-changed` checks every cached visitor again. A session whose visitor was refused or
   * lost its level ends.
   */
  const recheckAll = Effect.fn("KitshnGrants.recheckAll")(function* () {
    const entries = [...cache].flatMap(([key, entry]) =>
      entry._tag === "visitor" ? [{ key, headers: entry.visitor.headers }] : [],
    );
    // Refusals can change, so they are asked again on the next request.
    for (const [key, entry] of cache) if (entry._tag !== "visitor") cache.delete(key);
    for (const { key, headers } of entries) {
      const sentAt = yield* kitshn.grantsEpoch;
      const answer = yield* check(key, headers);
      // No answer, or a token that no longer verifies (it expired): the cached level holds until
      // its `until`. Only a lost grant ends a session.
      if (Option.isNone(answer) || answer.value._tag === "refused") continue;
      // A newer change came in meanwhile; its own re-check, queued behind this one, decides.
      if ((yield* kitshn.grantsEpoch) !== sentAt) continue;
      cache.set(key, answer.value);
    }
    const lost: Array<AuthSessionId> = [];
    for (const [sessionId, entry] of tracked) {
      const current = cache.get(entry.key);
      const keeps =
        current === undefined ||
        (current._tag === "visitor" && sessionAllowed(entry, current.visitor.levels));
      if (!keeps) {
        tracked.delete(sessionId);
        lost.push(sessionId);
      }
    }
    // A lost session is on disk before any reader of the new answers runs.
    if (lost.length > 0) {
      for (const sessionId of lost) pending.add(sessionId);
      yield* save;
      yield* Effect.logInfo(`kitshn grants: ${lost.length} sessions lost their access.`);
    }
    yield* SubscriptionRef.update(generation, (value) => value + 1);
    if (lost.length > 0) yield* revokePending;
  });
  const rechecks = yield* Semaphore.make(1);

  const setMachine = Effect.fn("KitshnGrants.setMachine")(function* (next: KitshnMachine) {
    if (machine?.id === next.id && machine.name === next.name) return;
    machine = next;
    yield* save;
  });

  // The connection at start meets an empty cache; a later one can follow a change T3 did not hear.
  let reconnect = false;
  yield* kitshn.live.pipe(
    Stream.runForEach((connection) =>
      connection === null
        ? Effect.void
        : Effect.gen(function* () {
            peerOrigins = new Set(peerOriginsOf(connection.registered.peers));
            yield* setMachine({
              id: connection.registered.machineId,
              name: connection.registered.machineName,
            });
            if (reconnect) yield* rechecks.withPermits(1)(recheckAll());
            reconnect = true;
          }),
    ),
    Effect.forkScoped,
  );
  const subscription = yield* kitshn.subscribe;
  yield* PubSub.take(subscription).pipe(
    Effect.flatMap((event) => {
      if (event.type === "grants-changed") return rechecks.withPermits(1)(recheckAll());
      if (event.type === "reach-changed") {
        return Effect.sync(() => {
          peerOrigins = new Set(peerOriginsOf(event.peers));
        });
      }
      // The event names no id: the id comes only from `register` or from the saved cache.
      if (event.type === "machine-changed" && machine !== null) {
        return setMachine({ id: machine.id, name: event.machineName });
      }
      return Effect.void;
    }),
    Effect.forever,
    Effect.forkScoped,
  );
  yield* Effect.suspend(() => (pending.size === 0 ? Effect.void : revokePending)).pipe(
    Effect.repeat(Schedule.spaced(REVOKE_RETRY)),
    Effect.forkScoped,
  );

  return KitshnGrants.of({
    active: Effect.sync(() => machine !== null),
    visitor,
    allowsSession,
    awaitLoss,
    machineMayExec: Effect.fn("KitshnGrants.machineMayExec")(function* (machineId) {
      const nowMs = yield* Clock.currentTimeMillis;
      return [...cache.values()].some(
        (entry) =>
          entry._tag === "visitor" &&
          entry.visitor.until > nowMs &&
          entry.visitor.subject.type === "machine" &&
          entry.visitor.subject.id === machineId &&
          entry.visitor.exec,
      );
    }),
    machine: Effect.sync(
      () => machine && { id: machine.id, name: displayName(machine.name, machine.id) ?? null },
    ),
    trustsPeerOrigin: (origin) => peerOrigins.has(origin),
    peerOrigins: () => [...peerOrigins].toSorted(),
  });
});

export const layer = Layer.effect(KitshnGrants, make);
