/**
 * Fork: an app token client pairs again by itself when a machine ends its session (MM-921). At
 * start and on each return to the foreground, it reads its machines from kitshn (K-1601). An
 * empty or refused list disables nothing and shows its reason.
 */
import { movedKitshnUrl } from "@t3tools/contracts/machineMap";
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
  type CloudflareAccessServiceToken,
  cloudflareAccessServiceToken,
  RequestHeaderStore,
  requestHeaderOrigin,
  withCloudflareAccessServiceToken,
} from "../connection/requestHeaders.ts";
import type { Marked } from "../errors/translatable.ts";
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
  newAddressMessage,
  NO_ACCESS_MESSAGE,
  REPAIRING_MESSAGE,
  planMachineSync,
  repairDelayMs,
  sessionRepairRequests,
  TOKEN_REFUSED_MESSAGE,
} from "./appTokenClient.ts";
import { noteAppTokenChange, watchAppTokenChanges } from "./appTokenChanges.ts";
import {
  appTokenEnvironmentIdsAtom,
  appTokenProblemAtom,
  appTokenRepairErrorAtom,
} from "./appTokenRepairErrors.ts";
import { issueMachinePairingCredential, makeKitshnTransport } from "./clientEnroll.ts";
import { type DeviceTransport, readDeviceMachines } from "./deviceInvite.ts";
import { deviceMachinesUrl, deviceTokenOrigin, sameKitshnZone } from "./kitshnZone.ts";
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
  /** Machines that somebody removed here. An invite takes out the ones that it names. */
  readonly appTokenRemovedOrigins?: ReadonlyArray<string>;
}

/**
 * Saves the enrollment of an invite that names the machines at `origins`. Returns the addresses of
 * the same kitshn that hold the token of the enrollment before: they get the new one too, because
 * later nothing tells that token from one that a person entered.
 */
export function saveEnrollment(
  host: Pick<AppTokenHost, "readState" | "saveState">,
  appTokenClient: AppTokenClient,
  origins: ReadonlyArray<string>,
): ReadonlyArray<string> {
  noteAppTokenChange();
  const { appTokenClient: before, appTokenRemovedOrigins: removed = [] } = host.readState();
  host.saveState({
    appTokenClient,
    appTokenRemovedOrigins: removed.filter((origin) => !origins.includes(origin)),
  });
  if (before?.clientId === undefined) return [];
  return [...appTokenOrigins(requestHeaderRules(), before.clientId)].filter(
    (origin) => deviceTokenOrigin(origin, appTokenClient.machinesUrl) !== null,
  );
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

/** The client id of the token of the enrollment, or null for an older record, which names none. */
const namedEnrollment = (client: AppTokenClient | null): string | null =>
  client?.clientId !== undefined &&
  client.machinesUrl.endsWith("/device/machines") &&
  appTokenOrigins(requestHeaderRules(), client.clientId).size > 0
    ? client.clientId
    : null;

/**
 * kitshn's `GET /device/machines` (K-1601), read with the token of the enrollment. An older record
 * names none: then each saved token is tried, newest first, until one gets machines, because an old
 * portal token gets an empty list. A phone without an app token has none.
 */
const readKitshn = Effect.fn("mobile.appTokenRepair.readKitshn")(function* (
  client: AppTokenClient | null,
  transport: DeviceTransport,
) {
  const kitshnUrl =
    client?.machinesUrl.endsWith("/device/machines") === true ? client.machinesUrl : null;
  const named = namedEnrollment(client);
  const candidates = deviceTokensNewestFirst(
    requestHeaderRules().filter(
      ({ origin }) => kitshnUrl === null || sameKitshnZone(origin, kitshnUrl),
    ),
    kitshnUrl === null ? null : requestHeaderOrigin(kitshnUrl),
  ).filter(({ token }) => named === null || token.clientId === named);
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
 * The kitshn token answered with machines: its listed origins and kitshn's own get it, for example
 * as the first token of a machine shared after the invite. Another token stays, because a person
 * can have entered it, unless `mayReplace` allows it.
 */
const adoptKitshnToken = Effect.fn("mobile.appTokenRepair.adoptKitshnToken")(function* (
  answer: Extract<DeviceListAnswer, { _tag: "machines" }>,
  isStale: () => boolean,
  mayReplace: (token: CloudflareAccessServiceToken) => Promise<boolean>,
) {
  const store = yield* RequestHeaderStore;
  const origins = new Set(
    [answer.machinesUrl, ...answer.machines.map((machine) => machine.origin)].flatMap(
      (url) => deviceTokenOrigin(url, answer.machinesUrl) ?? [],
    ),
  );
  for (const { origin } of deviceTokenWrites(requestHeaderRules(), origins, answer.token)) {
    const headers = requestHeaderRules().find((rule) => rule.origin === origin)?.headers ?? [];
    const current = cloudflareAccessServiceToken(headers);
    if (current !== null && !(yield* Effect.promise(() => mayReplace(current)))) continue;
    if (isStale()) return;
    const next = withCloudflareAccessServiceToken(headers, answer.token);
    yield* store.set(origin, next).pipe(Effect.ignore);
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

/** The machine origins of a saved environment, one per bearer route. */
function bearerOrigins(entry: ConnectionCatalogEntry): ReadonlyArray<string> {
  return connectionRoutes(entry).flatMap((route) => {
    if (route.target._tag !== "BearerConnectionTarget") return [];
    const httpBaseUrl = routeHttpBaseUrl(route);
    return httpBaseUrl === null ? [] : (requestHeaderOrigin(httpBaseUrl) ?? []);
  });
}

let requestSyncFromApp: (() => void) | null = null;

/**
 * Reads the machine list from kitshn now, because a person used an invite or pressed "Refresh
 * machines". The listed machines then get the token of kitshn in place of any other one.
 */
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
    "registerPairing" | "reaches"
  >;
}

/** Runs the repair until its scope closes. */
export const start = Effect.fn("mobile.appTokenRepair.start")(function* (
  host: AppTokenHost,
  { registry, onboarding }: AppTokenConnections,
) {
  const { atomRegistry } = host;
  const transport = makeKitshnTransport(host.send);
  const setError = (environmentId: EnvironmentId, message: Marked | null) =>
    atomRegistry.set(appTokenRepairErrorAtom(environmentId), message);
  const syncRequests = yield* Queue.sliding<void>(1);
  const requestSync = () => Queue.offerUnsafe(syncRequests, undefined);
  /** Set while a refresh of a person waits: whether they changed a token after it. */
  let changedSincePress: (() => boolean) | null = null;
  yield* Effect.acquireRelease(
    Effect.sync(() => {
      requestSyncFromApp = () => {
        changedSincePress = watchAppTokenChanges();
        requestSync();
      };
    }),
    () =>
      Effect.sync(() => {
        requestSyncFromApp = null;
      }),
  );
  const repairOrigins = yield* SubscriptionRef.make<ReadonlyMap<EnvironmentId, string>>(new Map());
  let tokenClientId: string | null = null;

  const pair = (
    origin: string,
    onlyIf: (saved: boolean) => boolean,
    expectedEnvironmentId?: EnvironmentId,
  ) =>
    Effect.tryPromise({
      try: () => issueMachinePairingCredential(host.send, origin),
      catch: (cause) => new MachinePairingError({ cause }),
    }).pipe(
      Effect.flatMap((credential) =>
        onboarding.registerPairing({
          pairingUrl: machinePairingUrl(origin, credential),
          automatic: { onlyIf },
          ...(expectedEnvironmentId === undefined ? {} : { expectedEnvironmentId }),
        }),
      ),
    );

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
  const removedOrigins = () => host.readState().appTokenRemovedOrigins ?? [];
  /** Turns a machine on that the repair turned off. A failure keeps the mark for the next list. */
  const turnOn = Effect.fnUntraced(function* (environmentId: EnvironmentId) {
    // Somebody can have switched it since the plan was made.
    if (!disabledByRepair().has(environmentId)) return;
    if (Option.isNone(yield* registry.setEnabled(environmentId, true).pipe(Effect.option))) return;
    setDisabledByRepair(environmentId, false);
    setError(environmentId, null);
  });

  const savedAppTokenEnvironments = Effect.fnUntraced(function* (listed: ReadonlySet<string>) {
    if (tokenClientId === null) return [] as ReadonlyArray<AppTokenEnvironment>;
    const origins = appTokenOrigins(requestHeaderRules(), tokenClientId);
    const entries = yield* SubscriptionRef.get(registry.entries);
    const saved: AppTokenEnvironment[] = [];
    for (const [environmentId, entry] of entries) {
      const own = bearerOrigins(entry).filter((origin) => origins.has(origin));
      const origin = own.find((candidate) => listed.has(candidate)) ?? own[0];
      if (origin !== undefined) saved.push({ environmentId, origin, enabled: entry.enabled });
    }
    return saved;
  });

  const sync = Effect.fn("mobile.appTokenRepair.sync")(function* (
    isStale: () => boolean,
    byPerson: boolean,
  ) {
    const saved = host.readState().appTokenClient ?? null;
    const named = namedEnrollment(saved) !== null;
    const portal = yield* readKitshn(saved, transport);
    if (isStale() || portal._tag === "none") return;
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
        if (bearerOrigins(entry).some((origin) => tokenOrigins.has(origin))) {
          setError(environmentId, TOKEN_REFUSED_MESSAGE);
        }
      }
      return;
    }
    const token = portal.token.clientId;
    tokenClientId = token;
    atomRegistry.set(appTokenProblemAtom, portal.machines.length === 0 ? EMPTY_LIST_MESSAGE : null);
    if (portal.machines.length > 0) {
      yield* adoptKitshnToken(portal, isStale, async (current) => {
        if (byPerson) return true;
        // An older record: only a token that kitshn knows came from there.
        return (
          !named &&
          (await readDeviceMachines(portal.machinesUrl, current, transport))._tag === "machines"
        );
      });
      if (isStale()) return;
      if (saved !== null) {
        yield* dropMovedKitshnHeaders(saved.machinesUrl, portal.machinesUrl, token);
        if (isStale()) return;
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
    const savedEnvironments = yield* savedAppTokenEnvironments(
      new Set(machines.map((machine) => machine.origin)),
    );
    // Also the ones that a person gave another token.
    const savedOrigins = new Set(
      [...(yield* SubscriptionRef.get(registry.entries)).values()].flatMap(bearerOrigins),
    );
    // Somebody added these again.
    const removed = removedOrigins().filter((origin) => !savedOrigins.has(origin));
    if (removed.length !== removedOrigins().length) {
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
    for (const environmentId of plan.enable) {
      if (isStale()) return;
      yield* turnOn(environmentId);
    }
    // A listed machine can be a saved one with a new address. Only the person adds that route.
    const lost = new Set([
      ...plan.disable,
      ...[...disabledByRepair()].filter(
        (id) =>
          !plan.enable.includes(id) &&
          savedEnvironments.some((saved) => saved.environmentId === id),
      ),
    ]);
    let unanswered = plan.offline.some((machine) => !savedOrigins.has(machine.origin));
    for (const machine of plan.pair) {
      if (savedOrigins.has(machine.origin)) continue;
      // It needs the token headers for its origin first.
      if (!appTokenOrigins(requestHeaderRules(), token).has(machine.origin)) {
        unanswered = true;
        continue;
      }
      const moved = yield* Effect.findFirst(lost, (environmentId) =>
        onboarding.reaches({ host: machine.origin, environmentId }),
      );
      if (isStale()) return;
      if (Option.isSome(moved)) {
        lost.delete(moved.value);
        yield* turnOn(moved.value);
        setError(moved.value, newAddressMessage(machine.origin));
        continue;
      }
      const onlyIf = () => !isStale() && !removedOrigins().includes(machine.origin);
      const paired = yield* pair(machine.origin, onlyIf).pipe(Effect.option);
      if (isStale()) return;
      unanswered ||= Option.isNone(paired);
    }
    for (const environmentId of lost) {
      if (isStale()) return;
      setError(environmentId, NO_ACCESS_MESSAGE);
      // The one that did not answer can be this machine, at its new address.
      if (unanswered || !plan.disable.includes(environmentId)) continue;
      const switched = yield* registry.setEnabled(environmentId, false).pipe(Effect.option);
      // Somebody who turned it off a moment before did it, not the repair.
      if (Option.getOrElse(switched, () => false)) setDisabledByRepair(environmentId, true);
    }
  });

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
      const origin = (yield* SubscriptionRef.get(repairOrigins)).get(environmentId);
      if (
        tokenClientId === null ||
        origin === undefined ||
        !bearerOrigins(entry).includes(origin) ||
        !appTokenOrigins(requestHeaderRules(), tokenClientId).has(origin)
      ) {
        return;
      }
      // A retry keeps the reason of an earlier failure, such as a refused token, on screen.
      if (atomRegistry.get(appTokenRepairErrorAtom(environmentId)) === null) {
        setError(environmentId, REPAIRING_MESSAGE);
      }
      const paired = yield* pair(origin, (saved) => saved, environmentId).pipe(Effect.exit);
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
  let known: ReadonlyMap<EnvironmentId, ConnectionCatalogEntry> = new Map();
  /** The repair removes no machine, so one that leaves was removed by a person. */
  const noteRemoved = (entries: typeof known) => {
    const gone = [...known].flatMap(([id, entry]) => (entries.has(id) ? [] : bearerOrigins(entry)));
    known = entries;
    const added = gone.filter(
      (origin) => origin.startsWith("https:") && !removedOrigins().includes(origin),
    );
    if (added.length === 0) return;
    host.saveState({ appTokenRemovedOrigins: [...removedOrigins(), ...added] });
  };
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
        noteRemoved(entries);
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
    Stream.runForEach(() => {
      const isStale = watchAppTokenChanges();
      const byPerson = changedSincePress?.() === false;
      changedSincePress = null;
      return sync(isStale, byPerson).pipe(
        Effect.ignoreCause,
        Effect.andThen(Effect.sync(() => (isStale() ? requestSync() : undefined))),
      );
    }),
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
