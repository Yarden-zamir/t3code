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
import { type OriginRequestHeaders, RequestHeaderStore } from "../connection/requestHeaders.ts";
import { EMPTY_LIST_MESSAGE, TOKEN_REFUSED_MESSAGE } from "./appTokenClient.ts";
import * as AppTokenRepair from "./appTokenRepair.ts";
import { appTokenRepairErrorAtom } from "./appTokenRepairErrors.ts";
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

function macEntry(enabled: boolean): ConnectionCatalogEntry {
  const connectionId = "connection-mac";
  return {
    target: new BearerConnectionTarget({ environmentId: macId, label: "Mac", connectionId }),
    profile: Option.some(
      new BearerConnectionProfile({
        environmentId: macId,
        label: "Mac",
        connectionId,
        httpBaseUrl: `${macOrigin}/`,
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
  readonly answer: { status: number; machines: ReadonlyArray<ReturnType<typeof listed>> };
}) {
  setRequestHeaderRules([token(macOrigin), token(KITSHN)]);
  const { answer } = options;
  const entries = yield* SubscriptionRef.make<ReadonlyMap<EnvironmentId, ConnectionCatalogEntry>>(
    new Map([[macId, macEntry(options.macEnabled ?? true)]]),
  );
  const state = yield* SubscriptionRef.make(options.macState ?? AVAILABLE_CONNECTION_STATE);
  const atomRegistry = AtomRegistry.make();
  const paired: Array<{ readonly url: string; readonly expected: string | undefined }> = [];
  const switched: Array<readonly [string, boolean]> = [];
  const retried: Array<string> = [];
  let saved: AppTokenRepair.AppTokenState = {
    appTokenClient: { machinesUrl: `${KITSHN}/device/machines`, clientId: "phone.access" },
  };
  const send: typeof fetch = async (input) => {
    const url = String(input);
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
        setEnabled: (id, enabled) => Effect.sync(() => void switched.push([id, enabled])),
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
        Effect.sync(() => setRequestHeaderRules([...requestHeaderRules(), { origin, headers }])),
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
    paired,
    switched,
    retried,
    settle,
    saved: () => saved,
    error: () => atomRegistry.get(appTokenRepairErrorAtom(macId)),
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
      expect(phone.error()).toBe(TOKEN_REFUSED_MESSAGE);
      expect(phone.switched).toEqual([]);
      expect(phone.paired).toEqual([]);
      phone.answer.status = 200;
      phone.answer.machines = [listed("mac")];
      AppTokenRepair.requestAppTokenSync();
      yield* phone.settle;
      expect(phone.retried).toEqual([macId]);
      expect(phone.error()).toBeNull();
    }).pipe(Effect.scoped),
  );
});
