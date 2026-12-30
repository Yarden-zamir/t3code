import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { afterEach, describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import * as TestClock from "effect/testing/TestClock";

import { BearerConnectionProfile, type ConnectionCatalogEntry } from "../connection/catalog.ts";
import {
  AVAILABLE_CONNECTION_STATE,
  BearerConnectionTarget,
  ConnectionBlockedError,
  type SupervisorConnectionState,
} from "../connection/model.ts";
import {
  cloudflareAccessServiceToken,
  type OriginRequestHeaders,
  RequestHeaderStore,
} from "../connection/requestHeaders.ts";
import * as Persistence from "../platform/persistence.ts";
import { EMPTY_LIST_MESSAGE, TOKEN_REFUSED_MESSAGE } from "./appTokenClient.ts";
import * as AppTokenRepair from "./appTokenRepair.ts";
import { appTokenProblemAtom, appTokenRepairErrorAtom } from "./appTokenRepairErrors.ts";
import { requestHeaderRules, setRequestHeaderRules } from "./requestHeaderRules.ts";

const KITSHN = "https://kitshn.example.com";
const macId = EnvironmentId.make("environment-mac");
const macOrigin = "https://t3-mac.example.com";

const token = (origin: string): OriginRequestHeaders => ({
  origin,
  headers: [
    { name: "CF-Access-Client-Id", value: "phone.access" },
    { name: "CF-Access-Client-Secret", value: "secret" },
  ],
});

const listed = (id: string) => ({
  id,
  name: id,
  origin: `https://t3-${id}.example.com`,
  card: id,
  capabilities: ["external:t3"],
  level: "control",
});

function macEntry(enabled: boolean, origin = macOrigin): ConnectionCatalogEntry {
  const connectionId = "connection-mac";
  return {
    target: new BearerConnectionTarget({ environmentId: macId, label: "Mac", connectionId }),
    profile: Option.some(
      new BearerConnectionProfile({
        environmentId: macId,
        label: "Mac",
        connectionId,
        httpBaseUrl: `${origin}/`,
        wsBaseUrl: "wss://t3-mac.example.com/",
      }),
    ),
    enabled,
  };
}

const refused: SupervisorConnectionState = {
  ...AVAILABLE_CONNECTION_STATE,
  phase: "blocked",
  lastFailure: new ConnectionBlockedError({ reason: "authentication", detail: "refused" }),
};

/** One phone with the Mac saved, and a kitshn that answers with `kitshn.answer`. */
const startPhone = Effect.fn("startPhone")(function* (options: {
  readonly macEnabled?: boolean;
  readonly macState?: SupervisorConnectionState;
  /** No machine is saved. */
  readonly empty?: boolean;
  readonly saved?: AppTokenRepair.AppTokenState;
  readonly macOrigin?: string;
  /** Tokens of other addresses. */
  readonly otherRules?: ReadonlyArray<OriginRequestHeaders>;
  readonly answer: { status: number; machines: ReadonlyArray<ReturnType<typeof listed>> };
}) {
  const otherRules = options.otherRules ?? [];
  const macToken = token(options.macOrigin ?? macOrigin);
  setRequestHeaderRules([
    ...(otherRules.some((rule) => rule.origin === macToken.origin) ? [] : [macToken]),
    ...otherRules,
    token(KITSHN),
  ]);
  const { answer } = options;
  const written: Array<{ readonly origin: string; readonly clientId: string | undefined }> = [];
  const entries = yield* SubscriptionRef.make<ReadonlyMap<EnvironmentId, ConnectionCatalogEntry>>(
    new Map(
      options.empty === true
        ? []
        : [[macId, macEntry(options.macEnabled ?? true, options.macOrigin)]],
    ),
  );
  const state = yield* SubscriptionRef.make(options.macState ?? AVAILABLE_CONNECTION_STATE);
  const atomRegistry = AtomRegistry.make();
  const paired: Array<{ readonly url: string; readonly expected: string | undefined }> = [];
  const switched: Array<readonly [string, boolean]> = [];
  const retried: Array<string> = [];
  const failing = { setEnabled: false };
  let saved: AppTokenRepair.AppTokenState = {
    ...options.saved,
    appTokenClient: { machinesUrl: `${KITSHN}/device/machines`, clientId: "phone.access" },
  };
  const asked: Array<string> = [];
  const send: typeof fetch = async (input, init) => {
    const url = String(input);
    asked.push(`${new Headers(init?.headers).get("CF-Access-Client-Id") ?? ""} ${url}`);
    const body = url.startsWith(KITSHN)
      ? { machines: answer.machines }
      : { id: "pairing", credential: "CODE", expiresAt: "2027-01-01T00:00:00.000Z" };
    const response = Response.json(body, {
      status: url.startsWith(KITSHN) ? answer.status : 200,
    });
    Object.defineProperty(response, "url", { value: url });
    return response;
  };
  yield* AppTokenRepair.start(
    {
      atomRegistry,
      send,
      readState: () => saved,
      saveState: (update) => {
        saved = { ...saved, ...update };
      },
      onForeground: () => () => undefined,
    },
    {
      registry: {
        entries,
        state: () => SubscriptionRef.get(state),
        stateChanges: () => SubscriptionRef.changes(state),
        setEnabled: (id, enabled) =>
          failing.setEnabled
            ? Effect.fail(
                new Persistence.ConnectionPersistenceError({
                  operation: "set-connection-enabled",
                  message: "disk full",
                }),
              )
            : Effect.sync(() => void switched.push([id, enabled])).pipe(
                Effect.andThen(
                  SubscriptionRef.update(entries, (current) =>
                    new Map(current).set(id, macEntry(enabled)),
                  ),
                ),
              ),
        retryNow: (id) =>
          Effect.sync(() => void retried.push(id)).pipe(
            Effect.andThen(SubscriptionRef.set(state, AVAILABLE_CONNECTION_STATE)),
          ),
      },
      onboarding: {
        registerPairing: (input) =>
          Effect.sync(() => {
            if ("pairingUrl" in input) {
              paired.push({ url: input.pairingUrl ?? "", expected: input.expectedEnvironmentId });
            }
            return macId;
          }),
      },
    },
  ).pipe(
    Effect.provideService(RequestHeaderStore, {
      get: () => Effect.succeed([]),
      set: (origin, headers) =>
        Effect.sync(() => {
          written.push({ origin, clientId: cloudflareAccessServiceToken(headers)?.clientId });
          setRequestHeaderRules([
            ...requestHeaderRules().filter((rule) => rule.origin !== origin),
            { origin, headers },
          ]);
        }),
    }),
  );
  /** Lets the debounced sync and the plain promises of its requests finish. */
  const settle = Effect.gen(function* () {
    for (let round = 0; round < 4; round++) {
      yield* TestClock.adjust("1 second");
      for (let turn = 0; turn < 50; turn++) yield* Effect.promise(() => Promise.resolve());
    }
  });
  yield* settle;
  return {
    answer,
    written,
    asked,
    entries,
    failing,
    paired,
    switched,
    retried,
    settle,
    saved: () => saved,
    error: () => atomRegistry.get(appTokenRepairErrorAtom(macId)),
    problem: () => atomRegistry.get(appTokenProblemAtom),
  };
});

afterEach(() => setRequestHeaderRules([]));

describe("appTokenRepair", () => {
  it.effect("pairs again with a listed machine that refuses its session", () =>
    Effect.gen(function* () {
      const phone = yield* startPhone({
        macState: refused,
        answer: { status: 200, machines: [listed("mac")] },
      });
      expect(phone.paired).toEqual([{ url: `${macOrigin}/#token=CODE`, expected: macId }]);
      expect(phone.retried).toEqual([macId]);
      expect(phone.error()).toBeNull();
    }).pipe(Effect.scoped),
  );

  it.effect("keeps every machine when kitshn lists none, and says so", () =>
    Effect.gen(function* () {
      const phone = yield* startPhone({ answer: { status: 200, machines: [] } });
      expect(phone.switched).toEqual([]);
      expect(phone.error()).toBe(EMPTY_LIST_MESSAGE);
    }).pipe(Effect.scoped),
  );

  it.effect("leaves a machine off that somebody turned off", () =>
    Effect.gen(function* () {
      const phone = yield* startPhone({
        macEnabled: false,
        macState: refused,
        answer: { status: 200, machines: [listed("mac")] },
      });
      expect(phone.switched).toEqual([]);
      expect(phone.paired).toEqual([]);
    }).pipe(Effect.scoped),
  );

  it.effect("turns off a machine that lost its access, and only that one on again", () =>
    Effect.gen(function* () {
      const phone = yield* startPhone({ answer: { status: 200, machines: [listed("other")] } });
      expect(phone.switched).toEqual([[macId, false]]);
      expect(phone.saved().appTokenDisabledEnvironmentIds).toEqual([macId]);
      // A machine that is new on the list gets the token of the list and is paired.
      expect(phone.paired).toEqual([
        { url: "https://t3-other.example.com/#token=CODE", expected: undefined },
      ]);
    }).pipe(Effect.scoped),
  );

  it.effect("asks for a new invite, and recovers with Refresh machines while none connects", () =>
    Effect.gen(function* () {
      const phone = yield* startPhone({ macState: refused, answer: { status: 403, machines: [] } });
      expect(phone.problem()).toBe(TOKEN_REFUSED_MESSAGE);
      // It belongs to the phone, not to a machine.
      expect(phone.error()).toBeNull();
      expect(phone.switched).toEqual([]);
      expect(phone.paired).toEqual([]);
      phone.answer.status = 200;
      phone.answer.machines = [listed("mac")];
      AppTokenRepair.requestAppTokenSync();
      yield* phone.settle;
      expect(phone.retried).toEqual([macId]);
      expect(phone.problem()).toBeNull();
    }).pipe(Effect.scoped),
  );

  it.effect("says that the token was refused while no machine is saved", () =>
    Effect.gen(function* () {
      const phone = yield* startPhone({ empty: true, answer: { status: 403, machines: [] } });
      expect(phone.problem()).toBe(TOKEN_REFUSED_MESSAGE);
    }).pipe(Effect.scoped),
  );

  it.effect("keeps tokens with the kitshn they belong to", () =>
    Effect.gen(function* () {
      const other = (origin: string, id: string): OriginRequestHeaders => ({
        origin,
        headers: [
          { name: "CF-Access-Client-Id", value: id },
          { name: "CF-Access-Client-Secret", value: "made-up" },
        ],
      });
      const phone = yield* startPhone({
        otherRules: [
          other("https://t3-nas.elsewhere.test", "elsewhere.access"),
          other("http://t3-old.example.com", "plain.access"),
        ],
        answer: { status: 403, machines: [] },
      });
      const lists = phone.asked.filter((entry) => entry.includes("/device/machines"));
      expect(lists).toEqual([`phone.access ${KITSHN}/device/machines`]);
    }).pipe(Effect.scoped),
  );

  it.effect("keeps a machine and its token when its entry on the list has no secure address", () =>
    Effect.gen(function* () {
      const plain = { ...listed("mac"), origin: "http://t3-mac.example.com" };
      const phone = yield* startPhone({
        answer: { status: 200, machines: [listed("other"), plain] },
        macOrigin: plain.origin,
      });
      expect(phone.switched).toEqual([]);
      expect(requestHeaderRules().filter(({ origin }) => origin === plain.origin)).toEqual([
        token(plain.origin),
      ]);
      expect(phone.paired.map(({ url }) => url)).toEqual([
        "https://t3-other.example.com/#token=CODE",
      ]);
    }).pipe(Effect.scoped),
  );

  it.effect("gives its token to machines of its own zone only", () =>
    Effect.gen(function* () {
      const other = (origin: string): OriginRequestHeaders => ({
        origin,
        headers: [
          { name: "CF-Access-Client-Id", value: "by-hand.access" },
          { name: "CF-Access-Client-Secret", value: "made-up" },
        ],
      });
      const extra = { ...listed("nas"), origin: "https://t3-nas.extra-zone.test" };
      const unknown = { ...listed("new"), origin: "https://t3-new.extra-zone.test" };
      const vps = listed("vps");
      const phone = yield* startPhone({
        macOrigin: extra.origin,
        otherRules: [other(extra.origin), other(vps.origin)],
        answer: { status: 200, machines: [vps, extra, unknown] },
      });
      const clientIds = (origin: string) =>
        phone.written.filter((write) => write.origin === origin).map((write) => write.clientId);
      expect(clientIds(vps.origin)).toEqual(["phone.access"]);
      expect(clientIds(extra.origin)).toEqual([]);
      expect(clientIds(unknown.origin)).toEqual([]);
      // Its entry stays as it is, and the new one is left to the person.
      expect(phone.switched).toEqual([]);
      expect(phone.paired.map(({ url }) => url)).toEqual([`${vps.origin}/#token=CODE`]);
    }).pipe(Effect.scoped),
  );

  it.effect("asks a machine that somebody removed only once", () =>
    Effect.gen(function* () {
      const phone = yield* startPhone({
        empty: true,
        answer: { status: 200, machines: [listed("mac")] },
      });
      // The registry here adds nothing, as it does for a removed machine.
      expect(phone.paired).toHaveLength(1);
      expect(phone.saved().appTokenRemovedOrigins).toEqual([macOrigin]);
      AppTokenRepair.requestAppTokenSync();
      yield* phone.settle;
      expect(phone.paired).toHaveLength(1);
      // Somebody added it again.
      yield* SubscriptionRef.set(phone.entries, new Map([[macId, macEntry(true)]]));
      yield* phone.settle;
      expect(phone.saved().appTokenRemovedOrigins).toEqual([]);
    }).pipe(Effect.scoped),
  );

  it.effect("tries again to turn on what it turned off, when the first save failed", () =>
    Effect.gen(function* () {
      const phone = yield* startPhone({
        macEnabled: false,
        saved: { appTokenDisabledEnvironmentIds: [macId] },
        answer: { status: 200, machines: [] },
      });
      phone.failing.setEnabled = true;
      phone.answer.machines = [listed("mac")];
      AppTokenRepair.requestAppTokenSync();
      yield* phone.settle;
      expect(phone.saved().appTokenDisabledEnvironmentIds).toEqual([macId]);
      phone.failing.setEnabled = false;
      AppTokenRepair.requestAppTokenSync();
      yield* phone.settle;
      expect(phone.switched).toEqual([[macId, true]]);
      expect(phone.saved().appTokenDisabledEnvironmentIds).toEqual([]);
    }).pipe(Effect.scoped),
  );

  it.effect("forgets that it turned a machine off once somebody switched it", () =>
    Effect.gen(function* () {
      const phone = yield* startPhone({
        macEnabled: false,
        saved: { appTokenDisabledEnvironmentIds: [macId] },
        answer: { status: 200, machines: [] },
      });
      yield* SubscriptionRef.set(phone.entries, new Map([[macId, macEntry(true)]]));
      yield* phone.settle;
      yield* SubscriptionRef.set(phone.entries, new Map([[macId, macEntry(false)]]));
      phone.answer.machines = [listed("mac")];
      yield* phone.settle;
      AppTokenRepair.requestAppTokenSync();
      yield* phone.settle;
      expect(phone.switched).toEqual([]);
    }).pipe(Effect.scoped),
  );
});
