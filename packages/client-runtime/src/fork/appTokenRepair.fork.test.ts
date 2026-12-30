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
import {
  EMPTY_LIST_MESSAGE,
  newAddressMessage,
  NO_ACCESS_MESSAGE,
  TOKEN_REFUSED_MESSAGE,
} from "./appTokenClient.ts";
import { noteAppTokenChange } from "./appTokenChanges.ts";
import * as AppTokenRepair from "./appTokenRepair.ts";
import {
  appTokenNoticesAtom,
  appTokenProblemAtom,
  appTokenRepairErrorAtom,
} from "./appTokenRepairErrors.ts";
import { requestHeaderRules, setRequestHeaderRules } from "./requestHeaderRules.ts";

const KITSHN = "https://kitshn.example.com";
const macId = EnvironmentId.make("environment-mac");
const vpsId = EnvironmentId.make("environment-vps");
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

/** The Mac with one more route, to `second`. */
function withRoute(entry: ConnectionCatalogEntry, second: string): ConnectionCatalogEntry {
  const { target, profile } = macEntry(true, second);
  return { ...entry, alternateRoutes: [{ target, profile }] };
}

function macEntry(enabled: boolean, origin = macOrigin): ConnectionCatalogEntry {
  const connectionId = `connection-${origin}`;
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

const tokenWithId = (
  origin: string,
  clientId: string,
  secret = "made-up",
): OriginRequestHeaders => ({
  origin,
  headers: [
    { name: "CF-Access-Client-Id", value: clientId },
    { name: "CF-Access-Client-Secret", value: secret },
  ],
});
const headersAt = (origin: string) =>
  requestHeaderRules().find((rule) => rule.origin === origin)?.headers ?? [];
const clientIdAt = (origin: string) => cloudflareAccessServiceToken(headersAt(origin))?.clientId;

/** One phone with the Mac saved, and a kitshn that answers with `kitshn.answer`. */
const startPhone = Effect.fn("startPhone")(function* (options: {
  readonly macEnabled?: boolean;
  readonly macState?: SupervisorConnectionState;
  /** No machine is saved. */
  readonly empty?: boolean;
  readonly saved?: AppTokenRepair.AppTokenState;
  readonly macOrigin?: string;
  /** Tokens that kitshn answers with an empty list. */
  readonly emptyFor?: ReadonlyArray<string>;
  /** A second machine is saved. */
  readonly vps?: boolean;
  /** Tokens of other addresses. */
  readonly otherRules?: ReadonlyArray<OriginRequestHeaders>;
  readonly answer: {
    status: number;
    machines: ReadonlyArray<ReturnType<typeof listed> & { online?: boolean }>;
  };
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
        : [
            [macId, macEntry(options.macEnabled ?? true, options.macOrigin)],
            ...(options.vps === true
              ? ([[vpsId, macEntry(true, "https://t3-vps.example.com")]] as const)
              : []),
          ],
    ),
  );
  const state = yield* SubscriptionRef.make(options.macState ?? AVAILABLE_CONNECTION_STATE);
  const atomRegistry = AtomRegistry.make();
  const paired: Array<{ url: string; expected: string | undefined; applies: boolean }> = [];
  const switched: Array<readonly [string, boolean]> = [];
  const retried: Array<string> = [];
  const failing: { setEnabled: boolean; beforeSwitch: Effect.Effect<void> } = {
    setEnabled: false,
    beforeSwitch: Effect.void,
  };
  let saved: AppTokenRepair.AppTokenState = {
    appTokenClient: { machinesUrl: `${KITSHN}/device/machines` },
    ...options.saved,
  };
  let foreground: () => void = () => undefined;
  const asked: Array<string> = [];
  /** What happens while kitshn has not answered yet. */
  const hooks: { onList?: () => void } = {};
  /** The saved machine that answers at an address of the list. */
  const answersAt = new Map<string, EnvironmentId>();
  const send: typeof fetch = async (input, init) => {
    const url = String(input);
    if (url.startsWith(KITSHN)) hooks.onList?.();
    asked.push(`${new Headers(init?.headers).get("CF-Access-Client-Id") ?? ""} ${url}`);
    const clientId = new Headers(init?.headers).get("CF-Access-Client-Id") ?? "";
    const body = url.startsWith(KITSHN)
      ? { machines: options.emptyFor?.includes(clientId) ? [] : answer.machines }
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
      onForeground: (listener) => {
        foreground = listener;
        return () => undefined;
      },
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
            : Effect.gen(function* () {
                yield* failing.beforeSwitch;
                const entry = (yield* SubscriptionRef.get(entries)).get(id)!;
                if (entry.enabled === enabled) return false;
                switched.push([id, enabled]);
                yield* SubscriptionRef.update(entries, (current) =>
                  new Map(current).set(id, { ...entry, enabled }),
                );
                return true;
              }),
        retryNow: (id) =>
          Effect.sync(() => void retried.push(id)).pipe(
            Effect.andThen(SubscriptionRef.set(state, AVAILABLE_CONNECTION_STATE)),
          ),
      },
      onboarding: {
        reaches: ({ host, environmentId }) =>
          Effect.sync(() => answersAt.get(host) === environmentId),
        registerPairing: (input) =>
          Effect.gen(function* () {
            const origin = new URL(input.pairingUrl ?? "").origin;
            if (answersAt.has(origin) && input.expectedEnvironmentId === undefined) {
              return yield* new ConnectionBlockedError({
                reason: "configuration",
                detail: "already saved",
              });
            }
            if ("pairingUrl" in input) {
              const expected = input.expectedEnvironmentId;
              const applies = input.automatic?.onlyIf?.(expected !== undefined) ?? true;
              paired.push({ url: input.pairingUrl ?? "", expected, applies });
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
    hooks,
    answersAt,
    entries,
    failing,
    paired,
    switched,
    retried,
    settle,
    saved: () => saved,
    host: {
      readState: () => saved,
      saveState: (update: AppTokenRepair.AppTokenState) => {
        saved = { ...saved, ...update };
      },
    },
    /** As when the app returns to the foreground: nobody asked for it. */
    foreground: () => foreground(),
    notices: () => atomRegistry.get(appTokenNoticesAtom),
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
      expect(phone.paired).toEqual([
        { url: `${macOrigin}/#token=CODE`, expected: macId, applies: true },
      ]);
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
        { url: "https://t3-other.example.com/#token=CODE", expected: undefined, applies: true },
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

  it.effect("asks only with the token at the address of kitshn, also when its list is empty", () =>
    Effect.gen(function* () {
      // Made by an earlier version, which wrote another id or none.
      const machinesUrl = `${KITSHN}/device/machines`;
      const phone = yield* startPhone({
        saved: { appTokenClient: { machinesUrl } },
        otherRules: [tokenWithId(macOrigin, "older.access")],
        emptyFor: ["phone.access"],
        answer: { status: 200, machines: [listed("mac")] },
      });
      expect(phone.asked).toEqual([`phone.access ${machinesUrl}`]);
      expect(headersAt(KITSHN)).toEqual(token(KITSHN).headers);
      expect(phone.problem()).toBe(EMPTY_LIST_MESSAGE);
    }).pipe(Effect.scoped),
  );

  it.effect("searches with the tokens of the zone when none is at the address of kitshn", () =>
    Effect.gen(function* () {
      const phone = yield* startPhone({ answer: { status: 200, machines: [] } });
      setRequestHeaderRules([token(macOrigin)]);
      phone.answer.machines = [listed("mac")];
      phone.foreground();
      yield* phone.settle;
      expect(headersAt(KITSHN)).toEqual(token(KITSHN).headers);
      expect(phone.problem()).toBeNull();
    }).pipe(Effect.scoped),
  );

  it.effect("gives a new secret to each address that holds the same id", () =>
    Effect.gen(function* () {
      const unlisted = "https://t3-old.example.com";
      const phone = yield* startPhone({
        otherRules: [
          tokenWithId(macOrigin, "phone.access", "older"),
          tokenWithId(unlisted, "phone.access", "older"),
          tokenWithId("https://t3-mac.elsewhere.test", "phone.access", "older"),
        ],
        answer: { status: 200, machines: [listed("mac")] },
      });
      expect(headersAt(macOrigin)).toEqual(token(macOrigin).headers);
      expect(headersAt(unlisted)).toEqual(token(unlisted).headers);
      expect(phone.written.map(({ origin }) => origin)).toEqual([macOrigin, unlisted]);
    }).pipe(Effect.scoped),
  );

  it.effect("switches no machine of another kitshn, also when its token looks the same", () =>
    Effect.gen(function* () {
      const phone = yield* startPhone({
        macOrigin: "https://t3-mac.elsewhere.test",
        answer: { status: 200, machines: [listed("other")] },
      });
      expect(phone.switched).toEqual([]);
      expect(phone.error()).toBeNull();
    }).pipe(Effect.scoped),
  );

  it.effect("a phone of the released app keeps its machines, tokens and switches", () =>
    Effect.gen(function* () {
      const vps = "https://t3-vps.example.com";
      const phone = yield* startPhone({
        otherRules: [token(vps)],
        answer: { status: 200, machines: [listed("mac"), listed("vps")] },
        macEnabled: false,
        vps: true,
      });
      yield* phone.settle;
      const entries = yield* SubscriptionRef.get(phone.entries);
      expect([...entries.values()].map((entry) => entry.enabled)).toEqual([false, true]);
      expect(phone.written).toEqual([]);
      expect(phone.switched).toEqual([]);
      expect(phone.paired).toEqual([]);
    }).pipe(Effect.scoped),
  );

  it.effect("keeps a token entered by hand until the person refreshes the machines", () =>
    Effect.gen(function* () {
      const phone = yield* startPhone({ answer: { status: 200, machines: [listed("mac")] } });
      // Entered while a refresh runs, which then starts again.
      phone.hooks.onList = () => {
        delete phone.hooks.onList;
        setRequestHeaderRules([tokenWithId(macOrigin, "by-hand.access"), token(KITSHN)]);
        noteAppTokenChange();
      };
      AppTokenRepair.requestAppTokenSync();
      yield* phone.settle;
      expect(clientIdAt(macOrigin)).toBe("by-hand.access");
      phone.foreground();
      yield* phone.settle;
      expect(clientIdAt(macOrigin)).toBe("by-hand.access");
      // It is a saved machine all the same.
      expect(phone.paired).toEqual([]);
      expect(phone.switched).toEqual([]);
      AppTokenRepair.requestAppTokenSync();
      yield* phone.settle;
      expect(clientIdAt(macOrigin)).toBe("phone.access");
    }).pipe(Effect.scoped),
  );

  it.effect("a refresh of the person does not cover a token entered or listed after it", () =>
    Effect.gen(function* () {
      const phone = yield* startPhone({ answer: { status: 200, machines: [listed("mac")] } });
      const enter = () => {
        setRequestHeaderRules([tokenWithId(macOrigin, "by-hand.access"), token(KITSHN)]);
        noteAppTokenChange();
      };
      AppTokenRepair.requestAppTokenSync();
      // Before the refresh starts.
      enter();
      yield* phone.settle;
      expect(clientIdAt(macOrigin)).toBe("by-hand.access");
      phone.answer.machines = [];
      AppTokenRepair.requestAppTokenSync();
      yield* phone.settle;
      phone.answer.machines = [listed("mac")];
      phone.foreground();
      yield* phone.settle;
      expect(clientIdAt(macOrigin)).toBe("by-hand.access");
    }).pipe(Effect.scoped),
  );

  it.effect("a listed machine with a token entered by hand delays no switch-off", () =>
    Effect.gen(function* () {
      const phone = yield* startPhone({
        otherRules: [
          tokenWithId(macOrigin, "by-hand.access"),
          tokenWithId("https://t3-old.example.com", "phone.access"),
        ],
        answer: { status: 200, machines: [] },
      });
      const oldId = EnvironmentId.make("environment-old");
      yield* SubscriptionRef.update(phone.entries, (current) =>
        new Map(current).set(oldId, macEntry(true, "https://t3-old.example.com")),
      );
      phone.answer.machines = [listed("mac")];
      phone.foreground();
      yield* phone.settle;
      expect(phone.switched).toEqual([[oldId, false]]);
    }).pipe(Effect.scoped),
  );

  it.effect("does not ask a new machine that is offline, and turns none off meanwhile", () =>
    Effect.gen(function* () {
      const phone = yield* startPhone({
        answer: { status: 200, machines: [{ ...listed("other"), online: false }] },
      });
      expect(phone.asked.filter((entry) => entry.includes("t3-other"))).toEqual([]);
      expect(phone.paired).toEqual([]);
      expect(phone.switched).toEqual([]);
      expect(phone.notices()).toEqual([{ environmentId: macId, message: NO_ACCESS_MESSAGE }]);
      phone.answer.machines = [listed("other")];
      phone.foreground();
      yield* phone.settle;
      expect(phone.paired).toHaveLength(1);
      expect(phone.switched).toEqual([[macId, false]]);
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
        otherRules: [other(extra.origin)],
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

  it.effect("keeps a removed machine removed until an invite names it, also while it is off", () =>
    Effect.gen(function* () {
      const phone = yield* startPhone({ answer: { status: 200, machines: [listed("mac")] } });
      yield* SubscriptionRef.set(phone.entries, new Map());
      AppTokenRepair.requestAppTokenSync();
      yield* phone.settle;
      expect(phone.saved().appTokenRemovedOrigins).toEqual([macOrigin]);
      expect(phone.paired).toEqual([]);
      const client = { machinesUrl: `${KITSHN}/device/machines` };
      AppTokenRepair.saveEnrollment(phone.host, client, ["https://t3-x.test"]);
      AppTokenRepair.requestAppTokenSync();
      yield* phone.settle;
      expect(phone.paired).toEqual([]);
      // The invite could not reach the machine, so a later list pairs it.
      AppTokenRepair.saveEnrollment(phone.host, client, [macOrigin]);
      AppTokenRepair.requestAppTokenSync();
      yield* phone.settle;
      expect(phone.paired.map(({ url, applies }) => [url, applies])).toEqual([
        [`${macOrigin}/#token=CODE`, true],
      ]);
    }).pipe(Effect.scoped),
  );

  it.effect("applies nothing from a list that it asked for before a new invite", () =>
    Effect.gen(function* () {
      const phone = yield* startPhone({ answer: { status: 200, machines: [] } });
      const invited = {
        origin: KITSHN,
        headers: [
          { name: "CF-Access-Client-Id", value: "new.access" },
          { name: "CF-Access-Client-Secret", value: "new-secret" },
        ],
      };
      const client = { machinesUrl: `${KITSHN}/device/machines` };
      phone.answer.machines = [listed("other")];
      phone.hooks.onList = () => {
        delete phone.hooks.onList;
        setRequestHeaderRules([token(macOrigin), invited]);
        AppTokenRepair.saveEnrollment(phone.host, client, []);
      };
      AppTokenRepair.requestAppTokenSync();
      yield* phone.settle;
      expect(phone.written.filter((write) => write.clientId !== "new.access")).toEqual([]);
      expect(phone.saved().appTokenClient).toEqual(client);
      // It reads the list again, with the new token.
      expect(phone.asked.filter((entry) => entry.startsWith("new.access"))).not.toEqual([]);
      expect(phone.written).toEqual([
        { origin: "https://t3-other.example.com", clientId: "new.access" },
      ]);
    }).pipe(Effect.scoped),
  );

  it.effect("shows no refusal of a token that an invite replaced meanwhile", () =>
    Effect.gen(function* () {
      const phone = yield* startPhone({ answer: { status: 200, machines: [] } });
      const client = { machinesUrl: `${KITSHN}/device/machines` };
      phone.hooks.onList = () => {
        phone.answer.status = 403;
        AppTokenRepair.saveEnrollment(phone.host, client, []);
        // The next list does not arrive, so it cannot clear a refusal.
        phone.hooks.onList = () => {
          phone.answer.status = 500;
        };
      };
      AppTokenRepair.requestAppTokenSync();
      yield* phone.settle;
      expect(phone.answer.status).toBe(500);
      expect(phone.problem()).toBe(EMPTY_LIST_MESSAGE);
    }).pipe(Effect.scoped),
  );

  it.effect("forgets a removal once somebody added the machine again", () =>
    Effect.gen(function* () {
      const phone = yield* startPhone({
        empty: true,
        saved: { appTokenRemovedOrigins: [macOrigin] },
        answer: { status: 200, machines: [listed("mac")] },
      });
      expect(phone.paired).toEqual([]);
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

  it.effect("does not take a machine for its own that somebody turned off a moment before", () =>
    Effect.gen(function* () {
      const phone = yield* startPhone({ answer: { status: 200, machines: [] } });
      phone.failing.beforeSwitch = SubscriptionRef.set(
        phone.entries,
        new Map([[macId, macEntry(false)]]),
      );
      phone.answer.machines = [listed("other")];
      AppTokenRepair.requestAppTokenSync();
      yield* phone.settle;
      expect(phone.saved().appTokenDisabledEnvironmentIds ?? []).toEqual([]);
      // Listed again, it stays off.
      phone.answer.machines = [listed("mac")];
      AppTokenRepair.requestAppTokenSync();
      yield* phone.settle;
      expect(phone.switched).toEqual([]);
    }).pipe(Effect.scoped),
  );

  it.effect("keeps a machine on that has a new address, and asks for the route", () =>
    Effect.gen(function* () {
      const phone = yield* startPhone({ answer: { status: 200, machines: [] } });
      const renamed = listed("studio");
      phone.answersAt.set(renamed.origin, macId);
      phone.answer.machines = [renamed];
      AppTokenRepair.requestAppTokenSync();
      yield* phone.settle;
      expect(phone.switched).toEqual([]);
      expect(phone.paired).toEqual([]);
      const message = newAddressMessage(renamed.origin);
      expect(phone.error()).toEqual(message);
      // Environments shows it although the machine has no connection error.
      expect(phone.notices()).toEqual([{ environmentId: macId, message }]);
      // The person adds it as a route, next to the old one.
      yield* SubscriptionRef.set(
        phone.entries,
        new Map([[macId, withRoute(macEntry(true), renamed.origin)]]),
      );
      AppTokenRepair.requestAppTokenSync();
      yield* phone.settle;
      expect(phone.switched).toEqual([]);
      expect(phone.error()).toBeNull();
    }).pipe(Effect.scoped),
  );

  it.effect("turns no machine off while a listed one does not pair, and says why", () =>
    Effect.gen(function* () {
      const phone = yield* startPhone({ answer: { status: 200, machines: [] } });
      const other = listed("other");
      phone.answersAt.set(other.origin, EnvironmentId.make("environment-other"));
      phone.answer.machines = [other];
      AppTokenRepair.requestAppTokenSync();
      yield* phone.settle;
      expect(phone.switched).toEqual([]);
      expect(phone.error()).toBe(NO_ACCESS_MESSAGE);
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
