import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import { AuthSessionId } from "@t3tools/contracts/baseSchemas";
import { MACHINE_LEVEL_SCOPES } from "@t3tools/contracts/machineMap";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import type * as Scope from "effect/Scope";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as TestClock from "effect/testing/TestClock";

import * as SessionStore from "../../auth/SessionStore.ts";
import * as ServerConfig from "../../config.ts";
import { kitshnMachineMcpClient } from "../forkEnvironmentAuth.ts";
import * as KitshnConnection from "./KitshnConnection.ts";
import { TEST_APP_CARD_ID, TEST_REGISTERED } from "./KitshnConnection.testkit.ts";
import { appLevelScopes } from "./kitshnGrantRules.ts";
import * as KitshnGrants from "./KitshnGrants.ts";

const DAY = 24 * 60 * 60 * 1000;

const tunnelRequest = (token: string) =>
  HttpServerRequest.fromWeb(
    new Request("http://127.0.0.1/api", { headers: { "cf-access-jwt-assertion": token } }),
  );
const localRequest = HttpServerRequest.fromWeb(new Request("http://127.0.0.1/api"));

/** What the daemon knows of one token: its visitor and the highest level on the app card. */
interface Holder {
  readonly visitor: KitshnConnection.Visitor;
  readonly level: KitshnConnection.Level | null;
}

const person = (level: KitshnConnection.Level | null): Holder => ({
  visitor: { verifier: "person", externalId: "sam@example.com", passkey: false },
  level,
});

const atLeast = (held: KitshnConnection.Level | null, asked: KitshnConnection.Level) =>
  held !== null && KitshnConnection.LEVELS.indexOf(held) >= KitshnConnection.LEVELS.indexOf(asked);

const kitshnSession = (id: string, scopes = appLevelScopes("standard")) => ({
  sessionId: AuthSessionId.make(id),
  subject: "kitshn:person:sam@example.com",
  scopes,
});

const harness = Effect.gen(function* () {
  const revoked = yield* Queue.unbounded<AuthSessionId>();
  const revokeFails = yield* Ref.make(false);
  /** The daemon's holders by token; a missing token does not verify. */
  const holders = yield* Ref.make(new Map<string, Holder>());
  /** While true, the daemon cannot answer `check`. */
  const unavailable = yield* Ref.make(false);
  const checks = yield* Ref.make(0);
  /** Runs inside the next `check`, before the daemon answers it. */
  const duringNextCheck = yield* Ref.make<Effect.Effect<void> | null>(null);
  const connection = yield* KitshnConnection.make;
  const daemon: KitshnConnection.LiveConnection = {
    registered: { ...TEST_REGISTERED, peers: [] },
    answerOp: () => Effect.void,
    endStream: () => Effect.void,
    request: (input) =>
      Effect.gen(function* () {
        if (input.type !== "check") return yield* Effect.die(`no answer for ${input.type}`);
        expect(input.cardId).toBe(TEST_APP_CARD_ID);
        yield* Ref.update(checks, (count) => count + 1);
        const during = yield* Ref.getAndSet(duringNextCheck, null);
        if (during !== null) yield* during;
        if (yield* Ref.get(unavailable)) {
          return yield* new KitshnConnection.KitshnRequestError({ message: "no daemon" });
        }
        const holder = (yield* Ref.get(holders)).get(
          input.headers["cf-access-jwt-assertion"] ?? "",
        );
        return {
          allowed: atLeast(holder?.level ?? null, input.level),
          visitor: holder?.visitor ?? null,
          reason: null,
        };
      }),
  };
  const dependencies = Layer.mergeAll(
    Layer.succeed(KitshnConnection.KitshnConnection, connection),
    Layer.mock(SessionStore.SessionStore)({
      cookieName: "t3_session",
      legacyCookieName: undefined,
      revoke: (sessionId) =>
        Effect.flatMap(Ref.get(revokeFails), (fails) =>
          fails
            ? Effect.fail(new SessionStore.SessionRevocationError({ sessionId, cause: "offline" }))
            : Queue.offer(revoked, sessionId).pipe(Effect.as(true)),
        ),
    }),
  );
  /** One server lifetime: closing its scope is a restart. */
  const start = Layer.build(KitshnGrants.layer.pipe(Layer.provide(dependencies))).pipe(
    Effect.map((context) => Context.get(context, KitshnGrants.KitshnGrants)),
  );
  return {
    connection,
    daemon,
    start,
    connect: Effect.all([connection.attach(daemon), connection.setAppCardId(TEST_APP_CARD_ID)]),
    disconnect: connection.attach(null),
    grantsChanged: connection.publish({ type: "grants-changed", cardIds: [TEST_APP_CARD_ID] }),
    holders,
    unavailable,
    checks,
    duringNextCheck,
    revoked,
    revokeFails,
  };
});

// Each test gets its own state dir, so one test never reads the saved file of another.
const isolated = <A, E>(
  effect: Effect.Effect<A, E, ServerConfig.ServerConfig | NodeServices.NodeServices | Scope.Scope>,
) =>
  effect.pipe(
    Effect.scoped,
    Effect.provide(
      ServerConfig.layerTest(process.cwd(), { prefix: "kitshn-grants-" }).pipe(
        Layer.provideMerge(NodeServices.layer),
      ),
    ),
  );

const visitorOf = (result: KitshnGrants.VisitorResult) => {
  if (result._tag !== "visitor") throw new Error(`expected a visitor, got ${result._tag}`);
  return result.visitor;
};

describe("KitshnGrants", () => {
  it.effect("trusts the pages of the newest list, also when an older event comes late", () =>
    isolated(
      Effect.gen(function* () {
        const kit = yield* harness;
        const grants = yield* kit.start;
        const reaches = (name: string) => ({
          ...kit.daemon,
          registered: {
            ...TEST_REGISTERED,
            peers: [
              {
                cardId: `card-${name}`,
                machineId: `place-${name}`,
                address: `${name}.example.com`,
                capabilities: ["external:t3"],
              },
            ],
          },
        });
        yield* Ref.set(kit.holders, new Map([["sam", person("use")]]));
        yield* kit.connect;
        yield* grants.visitor(tunnelRequest("sam"));

        // The handler of the events is busy with a check while the daemon closes and comes back.
        const busy = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();
        yield* Ref.set(
          kit.duringNextCheck,
          Deferred.succeed(busy, undefined).pipe(Effect.andThen(Deferred.await(release))),
        );
        yield* kit.grantsChanged;
        yield* Deferred.await(busy);
        yield* kit.connection.publish({ type: "reach-changed", peers: [] });
        yield* kit.connection.hold;
        yield* kit.connection.attach(reaches("b"));
        yield* Deferred.succeed(release, undefined);
        yield* TestClock.adjust("1 second");
        expect(grants.peerOrigins()).toEqual(["https://b.example.com"]);

        // A daemon that stays away keeps them; kitshn turned off here clears them at once.
        yield* kit.connection.hold;
        yield* kit.connection.endHold;
        expect(grants.trustsPeerOrigin("https://b.example.com")).toBe(true);
        yield* kit.disconnect;
        expect(grants.trustsPeerOrigin("https://b.example.com")).toBe(false);
      }),
    ),
  );

  it.effect("leaves requests without a token to T3, and fails closed without a daemon", () =>
    Effect.gen(function* () {
      const test = yield* harness;
      const grants = yield* test.start;
      const owner = {
        sessionId: AuthSessionId.make("owner"),
        subject: "desktop-paired",
        scopes: MACHINE_LEVEL_SCOPES.admin,
      };
      // A token with no daemon to check it opens nothing.
      expect(yield* grants.visitor(tunnelRequest("sam"))).toEqual({
        _tag: "refused",
        code: "unavailable",
      });
      yield* test.connect;
      expect(yield* grants.visitor(localRequest)).toEqual({ _tag: "anonymous" });
      expect(
        yield* KitshnGrants.kitshnAllowsSession(Option.some(grants), localRequest, owner),
      ).toBe(true);
      expect(
        yield* KitshnGrants.kitshnAllowsSession(
          Option.some(grants),
          localRequest,
          kitshnSession("s"),
        ),
      ).toBe(false);
      expect(yield* Ref.get(test.checks)).toBe(0);
      // A token that does not verify is refused.
      expect(yield* grants.visitor(tunnelRequest("nobody"))).toEqual({
        _tag: "refused",
        code: "invalid",
      });
    }).pipe(isolated),
  );

  it.effect("reads the highest allowed level, once per token until its lifetime ends", () =>
    Effect.gen(function* () {
      const test = yield* harness;
      yield* Ref.set(
        test.holders,
        new Map([
          ["sam", person("use")],
          ["kim", person(null)],
        ]),
      );
      yield* test.connect;
      const grants = yield* test.start;
      const sam = visitorOf(yield* grants.visitor(tunnelRequest("sam")));
      expect(sam.levels).toEqual({ app: "standard" });
      expect(sam.subject).toEqual({
        type: "person",
        id: "sam@example.com",
        name: "sam@example.com",
      });
      // A valid token without a grant names a visitor with no level.
      expect(visitorOf(yield* grants.visitor(tunnelRequest("kim"))).levels).toEqual({});
      const cached = yield* Ref.get(test.checks);
      yield* grants.visitor(tunnelRequest("sam"));
      expect(yield* Ref.get(test.checks)).toBe(cached);
      yield* TestClock.adjust(DAY);
      yield* grants.visitor(tunnelRequest("sam"));
      expect(yield* Ref.get(test.checks)).toBeGreaterThan(cached);
    }).pipe(isolated),
  );

  it.effect("re-checks on grants-changed: revokes a lowered session, keeps an expired token", () =>
    Effect.gen(function* () {
      const test = yield* harness;
      yield* Ref.set(
        test.holders,
        new Map([
          ["sam", person("control")],
          ["kim", person("use")],
        ]),
      );
      yield* test.connect;
      const grants = yield* test.start;
      const sam = visitorOf(yield* grants.visitor(tunnelRequest("sam")));
      const kim = visitorOf(yield* grants.visitor(tunnelRequest("kim")));
      expect(yield* grants.allowsSession(sam, kitshnSession("sam", appLevelScopes("admin")))).toBe(
        true,
      );
      expect(yield* grants.allowsSession(kim, kitshnSession("kim"))).toBe(true);

      // Sam drops to use. Kim's token no longer verifies, as when it expired.
      yield* Ref.set(test.holders, new Map([["sam", person("use")]]));
      yield* test.grantsChanged;
      // The revocation runs after the re-check, so Kim's answer is in by now.
      expect(yield* Queue.take(test.revoked)).toBe("sam");
      expect(yield* Queue.poll(test.revoked)).toEqual(Option.none());
      expect(visitorOf(yield* grants.visitor(tunnelRequest("kim"))).levels).toEqual({
        app: "standard",
      });

      // The daemon cannot answer: no session ends, and a new token is refused.
      const kept = visitorOf(yield* grants.visitor(tunnelRequest("sam")));
      yield* grants.allowsSession(kept, kitshnSession("sam-2"));
      yield* Ref.set(test.unavailable, true);
      yield* test.grantsChanged;
      expect(yield* grants.visitor(tunnelRequest("new"))).toEqual({
        _tag: "refused",
        code: "unavailable",
      });
      // The next re-check raises Sam's level; it runs after the one above, so both ran.
      yield* Ref.set(test.unavailable, false);
      yield* Ref.set(test.holders, new Map([["sam", person("control")]]));
      yield* test.grantsChanged;
      yield* grants.awaitLoss(kept, (latest) => latest.levels.app === "standard");
      expect(yield* Queue.poll(test.revoked)).toEqual(Option.none());
    }).pipe(isolated),
  );

  it.effect("never caches an answer that is older than a grants change", () =>
    Effect.gen(function* () {
      const test = yield* harness;
      yield* Ref.set(test.holders, new Map([["sam", person("control")]]));
      yield* test.connect;
      const grants = yield* test.start;
      // The grants drop to use while the check that answers control is on its way.
      yield* Ref.set(
        test.duringNextCheck,
        Ref.set(test.holders, new Map([["sam", person("use")]])).pipe(
          Effect.andThen(test.grantsChanged),
        ),
      );
      const sam = visitorOf(yield* grants.visitor(tunnelRequest("sam")));
      expect(sam.levels).toEqual({ app: "standard" });
      expect(visitorOf(yield* grants.visitor(tunnelRequest("sam"))).levels).toEqual({
        app: "standard",
      });
    }).pipe(isolated),
  );

  it.effect("asks again a minute after a refusal, which can end without grants-changed", () =>
    Effect.gen(function* () {
      const test = yield* harness;
      yield* test.connect;
      const grants = yield* test.start;
      const refused = { _tag: "refused", code: "invalid" };
      expect(yield* grants.visitor(tunnelRequest("sam"))).toEqual(refused);
      const asked = yield* Ref.get(test.checks);
      expect(yield* grants.visitor(tunnelRequest("sam"))).toEqual(refused);
      expect(yield* Ref.get(test.checks)).toBe(asked);
      yield* Ref.set(test.holders, new Map([["sam", person("use")]]));
      yield* TestClock.adjust("1 minute");
      expect(visitorOf(yield* grants.visitor(tunnelRequest("sam"))).levels).toEqual({
        app: "standard",
      });
    }).pipe(isolated),
  );

  it.effect("keeps a failed revocation on disk and runs it after a restart", () =>
    Effect.gen(function* () {
      const test = yield* harness;
      yield* Ref.set(test.holders, new Map([["sam", person("use")]]));
      yield* test.connect;
      yield* Ref.set(test.revokeFails, true);
      yield* Effect.scoped(
        Effect.gen(function* () {
          const grants = yield* test.start;
          const sam = visitorOf(yield* grants.visitor(tunnelRequest("sam")));
          yield* grants.allowsSession(sam, kitshnSession("sam"));
          yield* Ref.set(test.holders, new Map([["sam", person(null)]]));
          yield* test.grantsChanged;
          yield* grants.awaitLoss(sam, (latest) => latest.levels.app !== undefined);
        }),
      );
      yield* Ref.set(test.revokeFails, false);
      yield* test.start;
      expect(yield* Queue.take(test.revoked)).toBe("sam");
    }).pipe(isolated),
  );

  it.effect("gives another machine its MCP session, and exec only at control", () =>
    Effect.gen(function* () {
      const test = yield* harness;
      const place = (id: string, level: KitshnConnection.Level): Holder => ({
        visitor: {
          verifier: "place",
          externalId: id,
          passkey: false,
          ...(id === "vps" ? { displayName: "Cargo server" } : {}),
        },
        level,
      });
      yield* Ref.set(
        test.holders,
        new Map([
          ["vps-token", place("vps", "control")],
          ["pi-token", place("pi", "view")],
        ]),
      );
      yield* test.connect;
      const grants = yield* test.start;
      const session = (machine: string) => ({
        subject: `machine:${machine}`,
        method: "bearer-access-token",
        scopes: MACHINE_LEVEL_SCOPES.standard,
      });
      const client = yield* kitshnMachineMcpClient(tunnelRequest("vps-token"), session("vps")).pipe(
        Effect.provideService(KitshnGrants.KitshnGrants, grants),
      );
      expect(client).toMatchObject({
        machineId: "vps",
        peerLink: true,
        label: "machine Cargo server",
      });
      // The token of one machine never opens the session of another.
      expect(
        yield* kitshnMachineMcpClient(tunnelRequest("vps-token"), session("pi")).pipe(
          Effect.provideService(KitshnGrants.KitshnGrants, grants),
        ),
      ).toBeUndefined();
      const unnamed = yield* kitshnMachineMcpClient(tunnelRequest("pi-token"), session("pi")).pipe(
        Effect.provideService(KitshnGrants.KitshnGrants, grants),
      );
      expect(unnamed).toMatchObject({ machineId: "pi", label: "Linked machine" });
      expect(yield* grants.machineMayExec("vps")).toBe(true);
      expect(yield* grants.machineMayExec("pi")).toBe(false);
    }).pipe(isolated),
  );
});
