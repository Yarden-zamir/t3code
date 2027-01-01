/**
 * Fork: the desktop app on kitshn with its own device token (K-1601, K-1617), never the machine
 * token of the daemon (K-711). A pasted device invite gives the token; each T3 card
 * (`external:t3`) of the token's machine list becomes a saved environment, and goes again when the
 * list drops it.
 */
import { useAtomValue } from "@effect/atom-react";
import { useMessages } from "gt-react";
import {
  cloudflareAccessServiceToken,
  requestHeaderOrigin,
  withCloudflareAccessServiceToken,
} from "@t3tools/client-runtime/connection";
import {
  type DeviceTransport,
  exchangeDeviceInvite,
  parseDeviceInvite,
  readDeviceMachines,
} from "@t3tools/client-runtime/fork/deviceInvite";
import type { enrollWithDeviceInvite as EnrollWithDeviceInvite } from "@t3tools/client-runtime/fork/deviceEnroll";
import type { CloudflareAccessServiceToken } from "@t3tools/client-runtime/connection";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { movedKitshnUrl } from "@t3tools/contracts/machineMap";
import * as Schema from "effect/Schema";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { environmentCatalog } from "../connection/catalog";
import {
  connectPairing as connectPairingAtom,
  readRequestHeaders as readRequestHeadersAtom,
  saveRequestHeaders as saveRequestHeadersAtom,
} from "../connection/onboarding";
import { isPairingRefusal, pairSiblingOrigin } from "../connection/siblingEnvironments";
import { useEnvironments, usePrimaryEnvironment } from "../state/environments";
import { savedConnectionsAtom, savedConnectionsProblem } from "../connection/forkSavedConnections";
import { useMachineMapState } from "../state/machineMap";
import { useAtomCommand } from "../state/use-atom-command";
import { Button } from "../components/ui/button";
import { Input } from "../components/ui/input";
import { SettingsRow } from "../components/settings/settingsLayout";
import {
  applyDeviceList,
  attemptAfterRefusal,
  deviceSyncStep,
  type DeviceSyncTrigger,
  listedOrigins,
  loadZoneRule,
  nextPairAttempt,
  type PairAttempt,
  pairsDue,
  planDeviceMachines,
  type SavedEnvironment,
  signsInAgain,
} from "./deviceMachines.logic";
import { hostRefusesClock, hostRefusesSession, setSigningInOrigins } from "./deviceSignIn";

const CLIENT_KEY = "t3code:kitshn:device-client";
const MANAGED_KEY = "t3code:kitshn:device-origins";
/** How often the window checks if a sync is due. The check alone contacts nothing. */
const CHECK_MS = 30_000;
/** Per machine origin, for `pairsDue`. The join and the sync share it. */
const pairAttempts = new Map<string, PairAttempt>();
const pairsInFlight = new Map<string, Promise<void>>();
/** The listed machines that kitshn shows offline, from the last list read. */
let offlineOrigins: ReadonlySet<string> = new Set();
/** The client id of the device token that kitshn refused, until a list read works or it changes. */
let refusedClientId: string | null = null;
/** The environments in an error state at the last look, so only a new refusal pairs at once. */
let failedEnvironments: ReadonlySet<EnvironmentId> = new Set();
let listReadEpoch = 0;

// React Compiler reads a module `let` again where a component uses its `const` copy, also after a
// write. So these swaps stay outside components.
function replaceOffline(next: ReadonlySet<string>): ReadonlySet<string> {
  const previous = offlineOrigins;
  offlineOrigins = next;
  return previous;
}

/** The environments that were not in an error state at the last call. */
function newlyFailed(environmentIds: ReadonlyArray<EnvironmentId>): ReadonlySet<EnvironmentId> {
  const previous = failedEnvironments;
  failedEnvironments = new Set(environmentIds);
  return new Set(environmentIds.filter((id) => !previous.has(id)));
}

/** Stops the list reads that run now: a join replaced their token, or their component is gone. */
function stopListReads(): void {
  listReadEpoch += 1;
}

/** True once `stopListReads` ran after this call. */
function startListRead(): () => boolean {
  const epoch = listReadEpoch;
  return () => epoch !== listReadEpoch;
}

const DeviceClient = Schema.Struct({ machinesUrl: Schema.String, clientId: Schema.String });
const decodeClient = Schema.decodeUnknownOption(Schema.fromJsonString(DeviceClient));
const decodeOrigins = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Array(Schema.String)),
);

function readClient(): typeof DeviceClient.Type | null {
  const raw = globalThis.localStorage.getItem(CLIENT_KEY);
  if (raw === null) return null;
  const decoded = decodeClient(raw);
  if (decoded._tag === "None") throw new Error(`${CLIENT_KEY} holds an invalid value.`);
  return decoded.value;
}

function readManaged(): Set<string> {
  const raw = globalThis.localStorage.getItem(MANAGED_KEY);
  if (raw === null) return new Set();
  const decoded = decodeOrigins(raw);
  if (decoded._tag === "None") throw new Error(`${MANAGED_KEY} holds an invalid value.`);
  return new Set(decoded.value);
}

function writeManaged(origins: ReadonlySet<string>): void {
  globalThis.localStorage.setItem(MANAGED_KEY, JSON.stringify([...origins]));
}

const isTokenRefused = () => refusedClientId !== null && readClient()?.clientId === refusedClientId;

function publishSignIns(): void {
  const eligible = [...readManaged()].filter(
    (origin) => !offlineOrigins.has(origin) && signsInAgain(pairAttempts.get(origin)),
  );
  setSigningInOrigins(new Set(isTokenRefused() ? [] : eligible));
}

/** kitshn sends no CORS headers on its device routes, so the main process sends the request. */
const desktopTransport: DeviceTransport = (request) => {
  const send = window.desktopBridge?.kitshnDeviceRequest;
  return send === undefined
    ? Promise.reject(new Error("Only the desktop app joins with a device invite."))
    : send(request);
};

const desktopDeviceName = () => `T3 Code desktop · ${navigator.platform}`.slice(0, 200);

/** The request header steps that the invite and the sync share. */
function useDeviceSteps() {
  const connectPairing = useAtomCommand(connectPairingAtom, { reportFailure: false });
  const readRequestHeaders = useAtomCommand(readRequestHeadersAtom, { reportFailure: false });
  const saveRequestHeaders = useAtomCommand(saveRequestHeadersAtom, { reportFailure: false });
  const removeEnvironment = useAtomCommand(environmentCatalog.remove, { reportFailure: false });

  /** The saved token of `origin`, or null when it has none. Throws when the headers do not read. */
  const savedToken = async (origin: string) => {
    const current = await readRequestHeaders(origin);
    if (current._tag === "Failure") throw new Error(`Could not read the headers of ${origin}.`);
    return cloudflareAccessServiceToken(current.value);
  };
  const tokenOf = (origin: string) => savedToken(origin).catch(() => null);
  const saveToken = async (origin: string, token: CloudflareAccessServiceToken | null) => {
    const current = await readRequestHeaders(origin);
    if (current._tag === "Failure") throw new Error(`Could not read the headers of ${origin}.`);
    const saved = await saveRequestHeaders({
      origin,
      headers: withCloudflareAccessServiceToken(current.value, token),
    });
    if (saved._tag === "Failure") throw new Error(`Could not save the token for ${origin}.`);
  };
  /**
   * Keeps the outcome for `pairsDue`; throws with the reason when it fails. A token that kitshn
   * refused makes every failure a refusal: Access then blocks the request unreadably.
   */
  const pairOnce = async (origin: string) => {
    const error = await pairSiblingOrigin(origin, connectPairing, "omit");
    const refused = error !== null && (isTokenRefused() || isPairingRefusal(error));
    const outcome = error === null ? "paired" : refused ? "refused" : "failed";
    // A machine that the list dropped meanwhile starts anew when it comes back.
    if (readManaged().has(origin)) {
      pairAttempts.set(origin, nextPairAttempt(pairAttempts.get(origin), outcome, Date.now()));
    }
    publishSignIns();
    if (error !== null) throw error instanceof Error ? error : new Error(String(error));
  };
  /** Pairs after a pairing of the same machine that already runs, which can use an older token. */
  const pair = (origin: string): Promise<void> => {
    const before = pairsInFlight.get(origin)?.catch(() => undefined) ?? Promise.resolve();
    const next = before
      .then(() => pairOnce(origin))
      .finally(() => {
        if (pairsInFlight.get(origin) === next) pairsInFlight.delete(origin);
      });
    pairsInFlight.set(origin, next);
    return next;
  };
  return { savedToken, tokenOf, saveToken, pair, removeEnvironment };
}

/**
 * K-1209: moves a client saved on the old `kit.<zone>` host, with its token, to `kitshn.<zone>`.
 * A failed read or save throws before the old token goes, so the next sync tries again.
 */
async function movedClient(
  client: typeof DeviceClient.Type,
  steps: Pick<ReturnType<typeof useDeviceSteps>, "savedToken" | "saveToken">,
): Promise<typeof DeviceClient.Type> {
  const machinesUrl = movedKitshnUrl(client.machinesUrl);
  const from = requestHeaderOrigin(client.machinesUrl);
  const to = requestHeaderOrigin(machinesUrl);
  if (machinesUrl === client.machinesUrl || from === null || to === null) return client;
  const token = await steps.savedToken(from);
  if (token !== null) {
    await steps.saveToken(to, token);
    await steps.saveToken(from, null);
  }
  const moved = { ...client, machinesUrl };
  globalThis.localStorage.setItem(CLIENT_KEY, JSON.stringify(moved));
  return moved;
}

/** Loads with the list of public suffixes, which only a desktop app with a device token needs. */
const enrollDesktop: typeof EnrollWithDeviceInvite = async (invite, deps) =>
  (await import("@t3tools/client-runtime/fork/deviceEnroll")).enrollWithDeviceInvite(invite, deps);

/** The join of Settings > Machines; the `t3code://join-device` link runs the same. */
export function useJoinWithDeviceInvite() {
  const steps = useDeviceSteps();
  const m = useMessages();
  return async (text: string): Promise<{ readonly joined: boolean; readonly message: string }> => {
    // Before the exchange, because the invite works once and its token could not be saved.
    const problem = savedConnectionsProblem();
    if (problem !== null) return { joined: false, message: m(problem) };
    const invite = parseDeviceInvite(text);
    if (invite === null) {
      return {
        joined: false,
        message: "Paste a kitshn device invite link: https://<kitshn>/join/device#code=…",
      };
    }
    const managed = readManaged();
    const result = await enrollDesktop(invite, {
      exchange: (next) => exchangeDeviceInvite(next, desktopDeviceName(), desktopTransport),
      saveToken: (origin, token) => {
        // A list read with the old token must not write it over this one.
        stopListReads();
        return steps.saveToken(origin, token);
      },
      saveClient: (client) => globalThis.localStorage.setItem(CLIENT_KEY, JSON.stringify(client)),
      pair: async (machine) => {
        managed.add(machine.origin);
        writeManaged(managed);
        await steps.pair(machine.origin);
      },
    }).then(
      (enrolled) => enrolled,
      (cause: unknown) => (cause instanceof Error ? cause : new Error(String(cause))),
    );
    if (result instanceof Error) return { joined: false, message: result.message };
    return {
      joined: true,
      message: [
        `Joined as "${result.name}". Paired: ${result.paired.join(", ") || "none"}.`,
        ...result.failed.map((entry) => `${entry.name}: ${entry.reason}`),
        result.failed.some((entry) => !entry.byHand)
          ? "This app tries the other machines again by itself."
          : "",
      ]
        .filter(Boolean)
        .join("\n"),
    };
  };
}

/** Settings > Machines: paste a kitshn device invite for this desktop app. */
export function DeviceInviteSettingsRow() {
  const joinWithDeviceInvite = useJoinWithDeviceInvite();
  const [text, setText] = useState("");
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  const join = async () => {
    setPending(true);
    setMessage(null);
    const result = await joinWithDeviceInvite(text);
    setPending(false);
    setMessage(result.message);
    if (result.joined) setText("");
  };

  return (
    <SettingsRow
      title="Join with a device invite"
      description={
        message ??
        'Add this desktop app on the kitshn map under Who > "+ Add member" > "Device", then paste the invite link here. Each T3 machine that kitshn shares with it becomes an environment.'
      }
      control={
        <div className="flex gap-2">
          <Input
            aria-label="kitshn device invite"
            value={text}
            disabled={pending}
            onChange={(event) => setText(event.target.value)}
            placeholder="https://kitshn…/join/device#code=…"
          />
          <Button size="sm" disabled={pending || text.trim() === ""} onClick={() => void join()}>
            Join
          </Button>
        </div>
      }
    />
  );
}

/**
 * K-1617: keeps one saved environment per T3 card (`external:t3`) of the device's machine list.
 * A machine that refuses a session pairs again at once, held back by no list read or other
 * machine. Each read and pairing wakes kitshn, so `deviceSyncStep` and `pairsDue` limit them.
 */
export function DesktopDeviceMachines() {
  const primaryEnvironmentId = usePrimaryEnvironment()?.environmentId ?? null;
  // kitshn's id of this machine, so its own card never becomes a second environment.
  const ownMachineId = useMachineMapState(primaryEnvironmentId).state?.machine?.id ?? null;
  const { isReady: isListed, environments } = useEnvironments();
  // A machine that is saved but not loaded yet must not pair a second time.
  const isReady = useAtomValue(savedConnectionsAtom) === "ready" && isListed;
  const steps = useDeviceSteps();
  const running = useRef(false);
  const lastSyncAtMs = useRef<number | null>(null);

  const saved = environments
    .filter((environment) => environment.environmentId !== primaryEnvironmentId)
    .map((environment): SavedEnvironment => ({
      environmentId: environment.environmentId,
      origin: environment.displayUrl === null ? null : requestHeaderOrigin(environment.displayUrl),
      phase: environment.connection.phase,
    }));

  // Managed machines from the last list (or a join) that are not saved, or saved and refused.
  const pairWaiting = useEffectEvent(() => {
    if (!isReady || document.visibilityState === "hidden") return;
    const managed = readManaged();
    const due = pairsDue({
      waiting: planDeviceMachines({
        listed: [...managed],
        managed,
        saved: saved.map((entry) => ({
          ...entry,
          clockWrong: hostRefusesClock(entry.environmentId),
        })),
      }).pair,
      offline: offlineOrigins,
      attempts: pairAttempts,
      nowMs: Date.now(),
    });
    for (const origin of due) {
      if (pairsInFlight.has(origin)) continue;
      void steps.pair(origin).catch((error: unknown) => {
        console.warn("kitshn: could not add a machine.", origin, error);
      });
    }
  });

  const syncList = async (nowMs: number, isStale: () => boolean) => {
    const stored = readClient();
    // Before anything changes: without its rule for tokens, the app applies no list.
    if (stored !== null) await loadZoneRule();
    const client = stored === null ? null : await movedClient(stored, steps);
    const listOrigin = client === null ? null : requestHeaderOrigin(client.machinesUrl);
    // Until the server knows its kitshn id, its own card could look like another machine.
    if (client === null || listOrigin === null || ownMachineId === null) return;
    const token = await steps.tokenOf(listOrigin);
    if (token === null || isStale() || document.visibilityState === "hidden") return;
    lastSyncAtMs.current = nowMs;
    const list = await readDeviceMachines(client.machinesUrl, token, desktopTransport);
    if (isStale()) return;
    if (list._tag === "refused" && refusedClientId !== client.clientId) {
      refusedClientId = client.clientId;
      // The refusal explains the failures so far, so they get its backoff.
      for (const [origin, attempt] of pairAttempts) {
        if (attempt.outcome === "failed") {
          pairAttempts.set(origin, nextPairAttempt(attempt, "refused", attempt.atMs));
        }
      }
    }
    // A refused or unreadable list removes nothing; the token may only be new.
    if (list._tag !== "machines") return;
    refusedClientId = null;
    const wasOffline = replaceOffline(
      new Set(
        list.machines.flatMap((machine) =>
          machine.online === false ? (requestHeaderOrigin(machine.origin) ?? []) : [],
        ),
      ),
    );
    for (const origin of wasOffline) {
      const back = !offlineOrigins.has(origin);
      if (back && pairAttempts.get(origin)?.outcome === "failed") pairAttempts.delete(origin);
    }
    const managed = readManaged();
    const plan = planDeviceMachines({
      listed: listedOrigins(list.machines, ownMachineId, requestHeaderOrigin),
      managed,
      saved,
    });
    await applyDeviceList({
      plan,
      loadRule: loadZoneRule,
      remove: async ({ origin, environmentId }) => {
        if (environmentId !== null) {
          const removed = await steps.removeEnvironment(environmentId);
          if (removed._tag === "Failure") return;
        }
        await steps.saveToken(origin, null);
        pairAttempts.delete(origin);
        managed.delete(origin);
        writeManaged(managed);
      },
      machinesUrl: client.machinesUrl,
      token,
      manage: (origin) => {
        managed.add(origin);
        writeManaged(managed);
      },
      tokenOf: steps.tokenOf,
      saveToken: steps.saveToken,
      isStale,
    });
  };

  const runStep = async (trigger: DeviceSyncTrigger) => {
    const nowMs = Date.now();
    const step = deviceSyncStep({
      trigger,
      hidden: document.visibilityState === "hidden",
      running: running.current,
      lastSyncAtMs: lastSyncAtMs.current,
      nowMs,
    });
    if (step === "sync") {
      const isStale = startListRead();
      running.current = true;
      await syncList(nowMs, isStale).catch((error: unknown) => {
        console.error("kitshn: could not sync the device machines.", error);
      });
      running.current = false;
      if (isStale()) return;
    }
    publishSignIns();
    pairWaiting();
  };

  const sync = useEffectEvent((trigger: DeviceSyncTrigger) => {
    if (!isReady) return;
    void runStep(trigger).catch((error: unknown) => {
      console.error("kitshn: could not decide the device sync.", error);
    });
  });

  const failed = saved.filter(({ phase }) => phase === "error");
  const onRefused = useEffectEvent(() => {
    const newFailures = newlyFailed(failed.map(({ environmentId }) => environmentId));
    const fresh = new Set(
      failed.flatMap(({ environmentId, origin }) =>
        origin !== null && newFailures.has(environmentId) && hostRefusesSession(environmentId)
          ? [origin]
          : [],
      ),
    );
    if (fresh.size === 0) return;
    for (const origin of fresh) {
      const attempt = attemptAfterRefusal(pairAttempts.get(origin), Date.now());
      if (attempt === undefined) pairAttempts.delete(origin);
    }
    replaceOffline(new Set([...offlineOrigins].filter((origin) => !fresh.has(origin))));
    publishSignIns();
    pairWaiting();
  });
  const failedKey = failed
    .map(({ environmentId }) => environmentId)
    .toSorted()
    .join(" ");

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a refused session starts a pairing with another machine, outside React.
  useEffect(() => {
    onRefused();
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- Each newly refused machine pairs once.
  }, [failedKey]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- syncs with kitshn on visibility, focus and a timer, outside React.
  useEffect(() => {
    if (isReady) sync("event");
    const onVisibility = () => {
      if (document.visibilityState === "visible") sync("event");
    };
    const onFocus = () => sync("event");
    document.addEventListener("visibilitychange", onVisibility);
    globalThis.addEventListener("focus", onFocus);
    const timer = globalThis.setInterval(() => sync("tick"), CHECK_MS);
    return () => {
      stopListReads();
      document.removeEventListener("visibilitychange", onVisibility);
      globalThis.removeEventListener("focus", onFocus);
      globalThis.clearInterval(timer);
    };
  }, [isReady]);

  return null;
}
