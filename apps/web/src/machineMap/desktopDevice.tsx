/**
 * Fork: the desktop app on kitshn with its own device token (K-1601, K-1617), never the machine
 * token of the daemon (K-711). A pasted device invite gives the token; each T3 card
 * (`external:t3`) of the token's machine list becomes a saved environment, and goes again when the
 * list drops it.
 */
import {
  cloudflareAccessServiceToken,
  requestHeaderOrigin,
  withCloudflareAccessServiceToken,
} from "@t3tools/client-runtime/connection";
import {
  type DeviceTransport,
  enrollWithDeviceInvite,
  exchangeDeviceInvite,
  parseDeviceInvite,
  readDeviceMachines,
} from "@t3tools/client-runtime/fork/deviceInvite";
import type { CloudflareAccessServiceToken } from "@t3tools/client-runtime/connection";
import { movedKitshnUrl } from "@t3tools/contracts";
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
import { useMachineMapState } from "../state/machineMap";
import { useAtomCommand } from "../state/use-atom-command";
import { Button } from "../components/ui/button";
import { Input } from "../components/ui/input";
import { SettingsRow } from "../components/settings/settingsLayout";
import {
  attemptAfterRefusal,
  deviceSyncStep,
  type DeviceSyncTrigger,
  listedOrigins,
  nextPairAttempt,
  type PairAttempt,
  pairsDue,
  planDeviceMachines,
  type SavedEnvironment,
  signsInAgain,
} from "./deviceMachines.logic";
import { setSigningInOrigins } from "./deviceSignIn";

const CLIENT_KEY = "t3code:kitshn:device-client";
const MANAGED_KEY = "t3code:kitshn:device-origins";
/** How often the window checks if a sync is due. The check alone contacts nothing. */
const CHECK_MS = 30_000;
/** Per machine origin, for `pairsDue`. The join and the sync share it. */
const pairAttempts = new Map<string, PairAttempt>();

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
   * Pairs now and keeps the outcome for `pairsDue`; throws with the reason when it fails. A token
   * that kitshn refused makes every failure a refusal: Access then blocks the request unreadably.
   */
  const pair = async (origin: string, nowMs: number, tokenRefused = false) => {
    const error = await pairSiblingOrigin(origin, connectPairing, "omit");
    const outcome =
      error === null ? "paired" : tokenRefused || isPairingRefusal(error) ? "refused" : "failed";
    pairAttempts.set(origin, nextPairAttempt(pairAttempts.get(origin), outcome, nowMs));
    if (error !== null) throw error instanceof Error ? error : new Error(String(error));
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

/** The join of Settings > Machines; the `t3code://join-device` link runs the same. */
export function useJoinWithDeviceInvite() {
  const steps = useDeviceSteps();
  return async (text: string): Promise<{ readonly joined: boolean; readonly message: string }> => {
    const invite = parseDeviceInvite(text);
    if (invite === null) {
      return {
        joined: false,
        message: "Paste a kitshn device invite link: https://<kitshn>/join/device#code=…",
      };
    }
    const managed = readManaged();
    const result = await enrollWithDeviceInvite(invite, {
      exchange: (next) => exchangeDeviceInvite(next, desktopDeviceName(), desktopTransport),
      origin: requestHeaderOrigin,
      saveToken: steps.saveToken,
      saveClient: (client) => globalThis.localStorage.setItem(CLIENT_KEY, JSON.stringify(client)),
      pair: async (machine) => {
        managed.add(machine.origin);
        writeManaged(managed);
        await steps.pair(machine.origin, Date.now());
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
        result.failed.length > 0 ? "This app tries the other machines again by itself." : "",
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
        'Add this desktop app on the kitshn map with "Add device", then paste the invite link here. Each T3 machine that kitshn shares with it becomes an environment.'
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
 * A machine that refuses a session pairs again at once, then with a backoff, because Access can
 * take seconds to accept a new token. Each list read and pairing wakes kitshn, so they run only as
 * `deviceSyncStep` and `pairsDue` allow.
 */
export function DesktopDeviceMachines() {
  const primaryEnvironmentId = usePrimaryEnvironment()?.environmentId ?? null;
  // kitshn's id of this machine, so its own card never becomes a second environment.
  const ownMachineId = useMachineMapState(primaryEnvironmentId).state?.machine?.id ?? null;
  const { isReady, environments } = useEnvironments();
  const steps = useDeviceSteps();
  const running = useRef(false);
  const lastSyncAtMs = useRef<number | null>(null);
  // The listed machines that kitshn shows offline, from the last list read.
  const offline = useRef<ReadonlySet<string>>(new Set());
  // kitshn refused the device token at the last list read.
  const tokenRefused = useRef(false);
  const refusedBefore = useRef<ReadonlySet<string>>(new Set());

  const saved = environments
    .filter((environment) => environment.environmentId !== primaryEnvironmentId)
    .map((environment): SavedEnvironment => ({
      environmentId: environment.environmentId,
      origin: environment.displayUrl === null ? null : requestHeaderOrigin(environment.displayUrl),
      phase: environment.connection.phase,
    }));

  const publishSignIns = () =>
    setSigningInOrigins(
      new Set(
        [...readManaged()].filter(
          (origin) =>
            !tokenRefused.current &&
            !offline.current.has(origin) &&
            signsInAgain(pairAttempts.get(origin)),
        ),
      ),
    );

  // Managed machines from the last list (or a join) that are not saved, or saved and refused.
  const pairWaiting = async (nowMs: number) => {
    const managed = readManaged();
    const due = pairsDue({
      waiting: planDeviceMachines({ listed: [...managed], managed, saved }).pair,
      offline: offline.current,
      attempts: pairAttempts,
      nowMs,
    });
    for (const origin of due) {
      await steps.pair(origin, nowMs, tokenRefused.current).catch((error: unknown) => {
        console.warn("kitshn: could not add a machine.", origin, error);
      });
    }
  };

  const syncList = async (nowMs: number) => {
    const stored = readClient();
    const client = stored === null ? null : await movedClient(stored, steps);
    const listOrigin = client === null ? null : requestHeaderOrigin(client.machinesUrl);
    // Until the server knows its kitshn id, its own card could look like another machine.
    if (client === null || listOrigin === null || ownMachineId === null) return;
    const token = await steps.tokenOf(listOrigin);
    if (token === null) return;
    lastSyncAtMs.current = nowMs;
    const list = await readDeviceMachines(client.machinesUrl, token, desktopTransport);
    tokenRefused.current = list._tag === "refused";
    // A refused or unreadable list removes nothing; the token may only be new.
    if (list._tag !== "machines") return;
    const wasOffline = offline.current;
    offline.current = new Set(
      list.machines.flatMap((machine) =>
        machine.online === false ? (requestHeaderOrigin(machine.origin) ?? []) : [],
      ),
    );
    for (const origin of wasOffline) {
      const back = !offline.current.has(origin);
      if (back && pairAttempts.get(origin)?.outcome === "failed") pairAttempts.delete(origin);
    }
    const managed = readManaged();
    const plan = planDeviceMachines({
      listed: listedOrigins(list.machines, ownMachineId, requestHeaderOrigin),
      managed,
      saved,
    });
    for (const { origin, environmentId } of plan.remove) {
      if (environmentId !== null) {
        const removed = await steps.removeEnvironment(environmentId);
        if (removed._tag === "Failure") continue;
      }
      await steps.saveToken(origin, null);
      managed.delete(origin);
      writeManaged(managed);
    }
    for (const origin of plan.keep) {
      managed.add(origin);
      writeManaged(managed);
      const current = await steps.tokenOf(origin);
      if (current?.clientId !== token.clientId || current.clientSecret !== token.clientSecret) {
        await steps.saveToken(origin, token);
      }
    }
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
    if (step === "none") return;
    running.current = true;
    await (step === "sync" ? syncList(nowMs) : Promise.resolve())
      .then(() => {
        publishSignIns();
        return pairWaiting(nowMs);
      })
      .catch((error: unknown) => {
        console.error("kitshn: could not sync the device machines.", error);
      });
    running.current = false;
    publishSignIns();
  };

  const sync = useEffectEvent((trigger: DeviceSyncTrigger) => {
    if (!isReady) return;
    void runStep(trigger).catch((error: unknown) => {
      console.error("kitshn: could not decide the device sync.", error);
    });
  });

  const refused = saved.flatMap(({ origin, phase }) =>
    phase === "error" && origin !== null ? [origin] : [],
  );
  const onRefused = useEffectEvent(() => {
    const before = refusedBefore.current;
    refusedBefore.current = new Set(refused);
    const fresh = refused.filter((origin) => !before.has(origin));
    if (fresh.length === 0) return;
    const nowMs = Date.now();
    for (const origin of fresh) {
      const attempt = attemptAfterRefusal(pairAttempts.get(origin), nowMs);
      if (attempt === undefined) pairAttempts.delete(origin);
    }
    offline.current = new Set([...offline.current].filter((origin) => !fresh.includes(origin)));
    publishSignIns();
    sync("refused");
  });
  const refusedKey = refused.toSorted().join(" ");

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a refused session starts a pairing with another machine, outside React.
  useEffect(() => {
    onRefused();
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- Each newly refused machine pairs once.
  }, [refusedKey]);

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
      document.removeEventListener("visibilitychange", onVisibility);
      globalThis.removeEventListener("focus", onFocus);
      globalThis.clearInterval(timer);
    };
  }, [isReady]);

  return null;
}
