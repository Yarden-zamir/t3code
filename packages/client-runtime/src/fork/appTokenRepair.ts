/**
 * Fork: an app token client pairs again by itself when a machine ends its session (MM-921). At
 * start and on each return to the foreground, it reads its machines from kitshn (K-1601). An
 * empty or refused list disables nothing and shows its reason.
 */
import { deviceMachinesUrl, movedKitshnUrl, sameKitshnZone } from "@t3tools/contracts/machineMap";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";

import type { ConnectionCatalogEntry } from "../connection/catalog.ts";
import * as ConnectionOnboarding from "../connection/onboarding.ts";
import * as EnvironmentRegistry from "../connection/registry.ts";
import {
  cloudflareAccessServiceToken,
  RequestHeaderStore,
  requestHeaderOrigin,
  withCloudflareAccessServiceToken,
} from "../connection/requestHeaders.ts";
import { connectionRoutes, routeHttpBaseUrl } from "../connection/routes.ts";
import {
  appTokenOrigins,
  type DeviceListAnswer,
  deviceTokensNewestFirst,
  deviceTokenWrites,
  firstDeviceList,
  type AppTokenEnvironment,
  clearedByMachineList,
  EMPTY_LIST_MESSAGE,
  isRefusedSession,
  NO_ACCESS_MESSAGE,
  REPAIRING_MESSAGE,
  planMachineSync,
  repairDelayMs,
  sessionRepairRequests,
  TOKEN_REFUSED_MESSAGE,
} from "./appTokenClient.ts";
import {
  appTokenEnvironmentIdsAtom,
  appTokenProblemAtom,
  appTokenRepairErrorAtom,
} from "./appTokenRepairErrors.ts";
import { issueMachinePairingCredential, makeKitshnTransport } from "./clientEnroll.ts";
import { type DeviceTransport, deviceTokenOrigin, readDeviceMachines } from "./deviceInvite.ts";
import { requestHeaderRules } from "./requestHeaderRules.ts";

/** The machine refused to issue a pairing credential, or could not be reached. */
class MachinePairingError extends Schema.TaggedError<MachinePairingError>()("MachinePairingError", {
  cause: Schema.Defect(),
}) {}

/** The app token client of a phone (MM-913) and its machine list (MM-914). */
export interface AppTokenClient {
  readonly machinesUrl: string;
  readonly clientId?: string;
}

/** What the repair saves in the preferences of the app. A missing field keeps its value. */
export interface AppTokenState {
  readonly appTokenClient?: AppTokenClient;
  /** The environments that the repair turned off, the only ones that it turns on again. */
  readonly appTokenDisabledEnvironmentIds?: ReadonlyArray<string>;
  /** Listed machines that somebody removed here. A device invite empties it. */
  readonly appTokenRemovedOrigins?: ReadonlyArray<string>;
}

/** What each mobile app does its own way. */
export interface AppTokenHost {
  readonly atomRegistry: AtomRegistry.AtomRegistry;
  /** The plain fetch, without the saved headers. */
  readonly send: typeof fetch;
  readonly readState: () => AppTokenState;
  readonly saveState: (update: AppTokenState) => void;
  /** Calls `listener` on each return to the foreground. Returns how to stop. */
  readonly onForeground: (listener: () => void) => () => void;
  /** Also shows a refused device token on each machine, for an app without a place for the phone. */
  readonly refusalOnMachines?: boolean;
}

/**
 * kitshn's `GET /device/machines` (K-1601). Each saved token is tried, newest first, until one
 * gets machines: an old portal token gets an empty list. A token that kitshn refuses counts as
 * refused. A phone without an app token has none.
 */
const readKitshn = Effect.fn("mobile.appTokenRepair.readKitshn")(function* (
  savedMachinesUrl: string | null,
  transport: DeviceTransport,
) {
  const kitshnUrl =
    savedMachinesUrl?.endsWith("/device/machines") === true ? savedMachinesUrl : null;
  const candidates = deviceTokensNewestFirst(
    requestHeaderRules().filter(
      ({ origin }) => kitshnUrl === null || sameKitshnZone(origin, kitshnUrl),
    ),
    kitshnUrl === null ? null : requestHeaderOrigin(kitshnUrl),
  );
  return yield* Effect.promise(() =>
    firstDeviceList(
      candidates,
      // K-1209: a URL saved on the old host reads the new one; the sync then saves the new URL.
      (origin) => (kitshnUrl === null ? deviceMachinesUrl(origin) : movedKitshnUrl(kitshnUrl)),
      (machinesUrl, token) => readDeviceMachines(machinesUrl, token, transport),
    ),
  );
});

/**
 * The kitshn token answered with machines: its listed origins and kitshn's own get it, in place of
 * an old portal token or as the first token of a machine shared after the invite. So pairing and
 * the list use one token from now on.
 */
const adoptKitshnToken = Effect.fn("mobile.appTokenRepair.adoptKitshnToken")(function* (
  answer: Extract<DeviceListAnswer, { _tag: "machines" }>,
) {
  const store = yield* RequestHeaderStore;
  const origins = new Set(
    [answer.machinesUrl, ...answer.machines.map((machine) => machine.origin)].flatMap(
      (url) => deviceTokenOrigin(url, answer.machinesUrl) ?? [],
    ),
  );
  for (const write of deviceTokenWrites(requestHeaderRules(), origins, answer.token)) {
    yield* store.set(write.origin, write.headers).pipe(Effect.ignore);
  }
});

/**
 * K-1209: removes the service token from the old `kitshn` host `kit.<zone>` once its list moved to
 * `kitshn.<zone>` and the token is verified saved on the new host.
 */
const dropMovedKitshnHeaders = Effect.fn("mobile.appTokenRepair.dropMovedKitshnHeaders")(function* (
  savedUrl: string,
  machinesUrl: string,
  clientId: string,
) {
  const oldOrigin = requestHeaderOrigin(savedUrl);
  const newOrigin = requestHeaderOrigin(machinesUrl);
  if (
    savedUrl === machinesUrl ||
    movedKitshnUrl(savedUrl) !== machinesUrl ||
    oldOrigin === null ||
    newOrigin === null
  ) {
    return;
  }
  const rules = requestHeaderRules();
  if (!appTokenOrigins(rules, clientId).has(newOrigin)) return;
  const oldRule = rules.find((rule) => rule.origin === oldOrigin);
  if (oldRule === undefined) return;
  const nextHeaders = withCloudflareAccessServiceToken(oldRule.headers, null);
  const store = yield* RequestHeaderStore;
  yield* store.set(oldOrigin, nextHeaders).pipe(Effect.ignore);
});

/** The machine origin of each saved environment with a bearer route. */
function bearerOrigin(entry: ConnectionCatalogEntry): string | null {
  for (const route of connectionRoutes(entry)) {
    if (route.target._tag !== "BearerConnectionTarget") continue;
    const httpBaseUrl = routeHttpBaseUrl(route);
    const origin = httpBaseUrl === null ? null : requestHeaderOrigin(httpBaseUrl);
    if (origin !== null) return origin;
  }
  return null;
}

let requestSyncFromApp: (() => void) | null = null;

/** Reads the machine list from kitshn now: after an enrollment, or from "Refresh machines". */
export function requestAppTokenSync(): void {
  requestSyncFromApp?.();
}

function machinePairingUrl(origin: string, credential: string): string {
  const url = new URL(origin);
  url.hash = new URLSearchParams([["token", credential]]).toString();
  return url.toString();
}

/** The parts of the connection services that the repair uses. */
export interface AppTokenConnections {
  readonly registry: Pick<
    EnvironmentRegistry.EnvironmentRegistry["Service"],
    "entries" | "state" | "stateChanges" | "setEnabled" | "retryNow"
  >;
  readonly onboarding: Pick<
    ConnectionOnboarding.ConnectionOnboarding["Service"],
    "registerPairing"
  >;
}

/** Runs the repair until its scope closes. */
export const start = Effect.fn("mobile.appTokenRepair.start")(function* (
  host: AppTokenHost,
  { registry, onboarding }: AppTokenConnections,
) {
  const { atomRegistry } = host;
  const transport = makeKitshnTransport(host.send);
  const setError = (environmentId: EnvironmentId, message: string | null) =>
    atomRegistry.set(appTokenRepairErrorAtom(environmentId), message);
  const syncRequests = yield* Queue.sliding<void>(1);
  const requestSync = () => Queue.offerUnsafe(syncRequests, undefined);
  yield* Effect.acquireRelease(
    Effect.sync(() => {
      requestSyncFromApp = requestSync;
    }),
    () =>
      Effect.sync(() => {
        requestSyncFromApp = null;
      }),
  );
  const repairOrigins = yield* SubscriptionRef.make<ReadonlyMap<EnvironmentId, string>>(new Map());
  let tokenClientId: string | null = null;

  const pair = (origin: string, expectedEnvironmentId?: EnvironmentId) =>
    Effect.tryPromise({
      try: () => issueMachinePairingCredential(host.send, origin),
      catch: (cause) => new MachinePairingError({ cause }),
    }).pipe(
      Effect.flatMap((credential) =>
        onboarding.registerPairing({
          pairingUrl: machinePairingUrl(origin, credential),
          automatic: "repair",
          ...(expectedEnvironmentId === undefined ? {} : { expectedEnvironmentId }),
        }),
      ),
    );

  const isSaved = (environmentId: EnvironmentId) =>
    SubscriptionRef.get(registry.entries).pipe(Effect.map((entries) => entries.has(environmentId)));

  const disabledByRepair = (): ReadonlySet<EnvironmentId> =>
    new Set(
      (host.readState().appTokenDisabledEnvironmentIds ?? []) as ReadonlyArray<EnvironmentId>,
    );
  const setDisabledByRepair = (environmentId: EnvironmentId, disabled: boolean) => {
    const current = disabledByRepair();
    if (current.has(environmentId) === disabled) return;
    host.saveState({
      appTokenDisabledEnvironmentIds: disabled
        ? [...current, environmentId]
        : [...current].filter((id) => id !== environmentId),
    });
  };
  /** Whether the switch was saved. A failure keeps the mark, so the next list tries again. */
  const switchMachine = (environmentId: EnvironmentId, enabled: boolean) =>
    registry.setEnabled(environmentId, enabled).pipe(
      Effect.as(true),
      Effect.orElseSucceed(() => false),
    );

  const savedAppTokenEnvironments = Effect.gen(function* () {
    if (tokenClientId === null) return [] as ReadonlyArray<AppTokenEnvironment>;
    const origins = appTokenOrigins(requestHeaderRules(), tokenClientId);
    const entries = yield* SubscriptionRef.get(registry.entries);
    const saved: AppTokenEnvironment[] = [];
    for (const [environmentId, entry] of entries) {
      const origin = bearerOrigin(entry);
      if (origin !== null && origins.has(origin)) {
        saved.push({ environmentId, origin, enabled: entry.enabled });
      }
    }
    return saved;
  });

  const sync = Effect.gen(function* () {
    const saved = host.readState().appTokenClient ?? null;
    const portal = yield* readKitshn(saved?.machinesUrl ?? null, transport);
    if (portal._tag === "none") return;
    if (portal._tag === "refused") {
      yield* SubscriptionRef.set(repairOrigins, new Map());
      atomRegistry.set(appTokenProblemAtom, TOKEN_REFUSED_MESSAGE);
      if (host.refusalOnMachines !== true) return;
      // Access refused the token on every origin that holds one, so each of them is affected.
      const tokenOrigins = new Set(
        requestHeaderRules()
          .filter((rule) => cloudflareAccessServiceToken(rule.headers) !== null)
          .map((rule) => rule.origin),
      );
      for (const [environmentId, entry] of yield* SubscriptionRef.get(registry.entries)) {
        const origin = bearerOrigin(entry);
        if (origin !== null && tokenOrigins.has(origin)) {
          setError(environmentId, TOKEN_REFUSED_MESSAGE);
        }
      }
      return;
    }
    const token = portal.token.clientId;
    tokenClientId = token;
    atomRegistry.set(appTokenProblemAtom, portal.machines.length === 0 ? EMPTY_LIST_MESSAGE : null);
    if (portal.machines.length > 0) {
      yield* adoptKitshnToken(portal);
      if (saved !== null) {
        yield* dropMovedKitshnHeaders(saved.machinesUrl, portal.machinesUrl, token);
      }
    }
    if (saved?.machinesUrl !== portal.machinesUrl || saved.clientId !== token) {
      host.saveState({
        appTokenClient: { ...saved, machinesUrl: portal.machinesUrl, clientId: token },
      });
    }
    const machines = portal.machines.flatMap((machine) => {
      const origin = deviceTokenOrigin(machine.origin, portal.machinesUrl);
      return origin === null ? [] : [{ ...machine, origin }];
    });
    const savedEnvironments = yield* savedAppTokenEnvironments;
    const savedOrigins = new Set(savedEnvironments.map((environment) => environment.origin));
    const { appTokenRemovedOrigins = [] } = host.readState();
    // Somebody added these again.
    const removed = appTokenRemovedOrigins.filter((origin) => !savedOrigins.has(origin));
    if (removed.length !== appTokenRemovedOrigins.length) {
      host.saveState({ appTokenRemovedOrigins: removed });
    }
    atomRegistry.set(
      appTokenEnvironmentIdsAtom,
      savedEnvironments.map((environment) => environment.environmentId),
    );
    const plan = planMachineSync({
      machines,
      saved: savedEnvironments,
      disabledByRepair: disabledByRepair(),
      removedOrigins: new Set(removed),
      ignoredOrigins: new Set(
        portal.machines.map((machine) => requestHeaderOrigin(machine.origin)),
      ),
    });
    yield* SubscriptionRef.set(repairOrigins, plan.repairOrigins);
    if (machines.length === 0) {
      for (const environment of savedEnvironments) {
        setError(environment.environmentId, EMPTY_LIST_MESSAGE);
      }
      return;
    }
    for (const { environmentId } of savedEnvironments) {
      const error = atomRegistry.get(appTokenRepairErrorAtom(environmentId));
      if (error !== null && clearedByMachineList(error, plan.repairOrigins.has(environmentId))) {
        setError(environmentId, null);
      }
    }
    for (const environmentId of plan.disable) {
      if (!(yield* switchMachine(environmentId, false))) continue;
      setDisabledByRepair(environmentId, true);
      setError(environmentId, NO_ACCESS_MESSAGE);
    }
    for (const environmentId of plan.enable) {
      // Somebody can have switched it since the plan was made.
      if (!disabledByRepair().has(environmentId)) continue;
      if (!(yield* switchMachine(environmentId, true))) continue;
      setDisabledByRepair(environmentId, false);
      setError(environmentId, null);
    }
    // A machine that gained an arrow; it needs the token headers for its origin first.
    for (const machine of plan.pair) {
      if (!appTokenOrigins(requestHeaderRules(), token).has(machine.origin)) continue;
      const paired = yield* pair(machine.origin).pipe(Effect.option);
      // The registry kept a removed machine removed, so later lists need not ask it again.
      if (Option.isSome(paired) && !(yield* isSaved(paired.value))) {
        const { appTokenRemovedOrigins = [] } = host.readState();
        host.saveState({ appTokenRemovedOrigins: [...appTokenRemovedOrigins, machine.origin] });
      }
    }
  }).pipe(Effect.withSpan("mobile.appTokenRepair.sync"));

  /** Pairs again until the session works, the environment leaves, or the token is refused. */
  const repair = Effect.fn("mobile.appTokenRepair.repair")(function* (
    environmentId: EnvironmentId,
  ) {
    for (let failures = 0; ; failures++) {
      if (failures > 0) {
        // "Retry now" leaves the blocked state: stop waiting, so the refusal that follows
        // pairs again at once instead of after the backoff.
        yield* Effect.raceFirst(
          Effect.sleep(repairDelayMs(failures)),
          registry.stateChanges(environmentId).pipe(
            Stream.filter((state) => state.phase !== "blocked"),
            Stream.runHead,
            Effect.ignore,
          ),
        );
      }
      const entry = (yield* SubscriptionRef.get(registry.entries)).get(environmentId);
      const state = yield* registry.state(environmentId).pipe(Effect.option);
      // The environment left, or connected again in the meantime.
      if (entry === undefined || !entry.enabled) return;
      if (Option.isNone(state) || !isRefusedSession(state.value)) return;
      const origin = bearerOrigin(entry);
      if (
        tokenClientId === null ||
        origin === null ||
        (yield* SubscriptionRef.get(repairOrigins)).get(environmentId) !== origin ||
        !appTokenOrigins(requestHeaderRules(), tokenClientId).has(origin)
      ) {
        return;
      }
      // A retry keeps the reason of an earlier failure, such as a refused token, on screen.
      if (atomRegistry.get(appTokenRepairErrorAtom(environmentId)) === null) {
        setError(environmentId, REPAIRING_MESSAGE);
      }
      const paired = yield* pair(origin, environmentId).pipe(Effect.exit);
      if (paired._tag === "Success") {
        setError(environmentId, null);
        const current = (yield* SubscriptionRef.get(registry.entries)).get(environmentId);
        if (current?.enabled === true) yield* registry.retryNow(environmentId);
        return;
      }
      // The machine refused the pairing: read the portal for why (token gone, or no arrow).
      requestSync();
    }
  });

  const watched = new Map<EnvironmentId, Fiber.Fiber<void, unknown>>();
  const watch = (environmentId: EnvironmentId) =>
    sessionRepairRequests(
      environmentId,
      registry.stateChanges(environmentId).pipe(
        Stream.tap((state) =>
          Effect.sync(() => {
            if (
              isRefusedSession(state) &&
              atomRegistry.get(appTokenEnvironmentIdsAtom).includes(environmentId) &&
              !SubscriptionRef.getUnsafe(repairOrigins).has(environmentId)
            ) {
              requestSync();
            }
          }),
        ),
      ),
      SubscriptionRef.changes(repairOrigins),
    ).pipe(
      // A repair runs at most once at a time per environment; blocked states during it wait.
      Stream.runForEach(() => repair(environmentId)),
      Effect.ignore,
    );

  yield* SubscriptionRef.changes(registry.entries).pipe(
    Stream.runForEach((entries) =>
      Effect.gen(function* () {
        for (const [environmentId, fiber] of watched) {
          if (entries.has(environmentId)) continue;
          yield* Fiber.interrupt(fiber);
          watched.delete(environmentId);
        }
        // A machine that is on again is no longer one that the repair turned off.
        for (const environmentId of disabledByRepair()) {
          if (entries.get(environmentId)?.enabled) setDisabledByRepair(environmentId, false);
        }
        let added = false;
        for (const environmentId of entries.keys()) {
          if (watched.has(environmentId)) continue;
          watched.set(environmentId, yield* Effect.forkScoped(watch(environmentId)));
          added = true;
        }
        // The saved catalog, with its token headers, loads after start: sync once it is there.
        if (added) requestSync();
      }),
    ),
    Effect.forkScoped,
  );

  yield* Effect.acquireRelease(
    Effect.sync(() => host.onForeground(requestSync)),
    (stop) => Effect.sync(stop),
  );
  yield* Stream.fromQueue(syncRequests).pipe(
    Stream.debounce("500 millis"),
    Stream.runForEach(() => sync.pipe(Effect.ignoreCause)),
    Effect.forkScoped,
  );
  requestSync();
});

export const layer = (host: AppTokenHost) =>
  Layer.effectDiscard(
    Effect.gen(function* () {
      yield* start(host, {
        registry: yield* EnvironmentRegistry.EnvironmentRegistry,
        onboarding: yield* ConnectionOnboarding.ConnectionOnboarding,
      });
    }),
  );
