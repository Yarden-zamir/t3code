/** Fork: the desktop app's machines from its kitshn device token (K-1617), as pure decisions. */
import type {
  CloudflareAccessServiceToken,
  EnvironmentConnectionPhase,
} from "@t3tools/client-runtime/connection";
import type { ClientMachine } from "@t3tools/contracts/machineMap";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";

export interface SavedEnvironment {
  readonly environmentId: EnvironmentId;
  /** The http(s) origin of its saved route, or null. */
  readonly origin: string | null;
  readonly phase: EnvironmentConnectionPhase;
  /** The machine refused the clock of this device. A new pairing does not set it right. */
  readonly clockWrong?: boolean;
}

export interface DeviceMachinesPlan {
  /** Listed origins that this app manages: they keep the device token. */
  readonly keep: ReadonlyArray<string>;
  /** Listed origins to pair: not saved yet, or saved and refused. The caller backs off. */
  readonly pair: ReadonlyArray<string>;
  /** Managed origins that the list dropped: remove their environment and token. */
  readonly remove: ReadonlyArray<{
    readonly origin: string;
    readonly environmentId: EnvironmentId | null;
  }>;
}

/**
 * Decides which machines to add, pair again and remove. Only `managed`, the origins this app
 * added, ever go, so a hand-saved environment stays. An empty list says nothing about access,
 * for example before cards have addresses, so it removes nothing.
 */
export function planDeviceMachines(input: {
  readonly listed: ReadonlyArray<string>;
  readonly managed: ReadonlySet<string>;
  readonly saved: ReadonlyArray<SavedEnvironment>;
}): DeviceMachinesPlan {
  const savedByOrigin = new Map(
    input.saved.flatMap((environment) =>
      environment.origin === null ? [] : [[environment.origin, environment] as const],
    ),
  );
  const listed = new Set(input.listed);
  const keep: Array<string> = [];
  const pair: Array<string> = [];
  for (const origin of listed) {
    const saved = savedByOrigin.get(origin);
    if (saved !== undefined && !input.managed.has(origin)) continue;
    keep.push(origin);
    if (saved === undefined || (saved.phase === "error" && saved.clockWrong !== true))
      pair.push(origin);
  }
  const remove =
    listed.size === 0
      ? []
      : [...input.managed]
          .filter((origin) => !listed.has(origin))
          .map((origin) => ({
            origin,
            environmentId: savedByOrigin.get(origin)?.environmentId ?? null,
          }));
  return { keep, pair, remove };
}

/**
 * The origins of the listed machines that this app adds. This machine's own card is left out:
 * the primary environment already is that machine, under its loopback address.
 */
export function listedOrigins(
  machines: ReadonlyArray<ClientMachine>,
  ownMachineId: string | null,
  originOf: (url: string) => string | null,
): ReadonlyArray<string> {
  return machines.flatMap((machine) =>
    machine.id === ownMachineId ? [] : (originOf(machine.origin) ?? []),
  );
}

/** Loads with the list of public suffixes, which only a desktop app with a device token needs. */
export const loadZoneRule = () => import("@t3tools/client-runtime/fork/kitshnZone");

/**
 * Applies a list: removes the machines that it dropped, then gives the token to the others. The
 * zone rule loads first, so a failure to load it changes nothing.
 */
export async function applyDeviceList(
  input: Omit<Parameters<typeof giveDeviceToken>[0], "origins" | "deviceTokenOrigin"> & {
    readonly plan: Pick<DeviceMachinesPlan, "keep" | "remove">;
    readonly loadRule: () => Promise<
      Pick<Parameters<typeof giveDeviceToken>[0], "deviceTokenOrigin">
    >;
    readonly remove: (machine: DeviceMachinesPlan["remove"][number]) => Promise<void>;
  },
): Promise<void> {
  const { deviceTokenOrigin } = await input.loadRule();
  for (const machine of input.plan.remove) {
    if (input.isStale()) return;
    await input.remove(machine);
  }
  await giveDeviceToken({ ...input, origins: input.plan.keep, deviceTokenOrigin });
}

/**
 * After a list read: the app manages each of `origins` in the main zone of the kitshn that
 * answered, and gives it the device token. A machine in an additional zone keeps what it has.
 */
async function giveDeviceToken(input: {
  readonly origins: ReadonlyArray<string>;
  readonly deviceTokenOrigin: (url: string, kitshnUrl: string) => string | null;
  /** The machine list of the kitshn that answered. */
  readonly machinesUrl: string;
  readonly token: CloudflareAccessServiceToken;
  readonly manage: (origin: string) => void;
  readonly tokenOf: (origin: string) => Promise<CloudflareAccessServiceToken | null>;
  readonly saveToken: (origin: string, token: CloudflareAccessServiceToken) => Promise<void>;
  readonly isStale: () => boolean;
}): Promise<void> {
  const { token, isStale, deviceTokenOrigin } = input;
  for (const origin of input.origins) {
    if (isStale()) return;
    if (deviceTokenOrigin(origin, input.machinesUrl) === null) continue;
    input.manage(origin);
    const current = await input.tokenOf(origin);
    if (isStale()) return;
    if (current?.clientId !== token.clientId || current.clientSecret !== token.clientSecret) {
      await input.saveToken(origin, token);
    }
  }
}

/** The least time between two reads of the machine list from the timer, while visible. */
export const LIST_INTERVAL_MS = 5 * 60_000;
/** The least time between two list reads from focus or visibility, so app switches stay cheap. */
export const LIST_EVENT_GAP_MS = 30_000;
/** The longest wait before a machine that failed to pair is tried again. */
export const PAIR_RETRY_MAX_MS = 2 * LIST_INTERVAL_MS;

/** The wait after a pairing that did not reach the machine, doubled per failure. */
export const PAIR_RETRY_MIN_MS = 30_000;

/** `event`: the window became visible or got focus. `tick`: the timer. */
export type DeviceSyncTrigger = "event" | "tick";

/**
 * Decides if one sync trigger reads the machine list. A hidden window and a read in flight do
 * nothing. A read that came due while hidden runs on the next event.
 */
export function deviceSyncStep(input: {
  readonly trigger: DeviceSyncTrigger;
  readonly hidden: boolean;
  readonly running: boolean;
  readonly lastSyncAtMs: number | null;
  readonly nowMs: number;
}): "none" | "sync" {
  if (input.hidden || input.running) return "none";
  const gapMs = input.trigger === "tick" ? LIST_INTERVAL_MS : LIST_EVENT_GAP_MS;
  const due = input.lastSyncAtMs === null || input.nowMs - input.lastSyncAtMs >= gapMs;
  return due ? "sync" : "none";
}

/**
 * The last pairing of one machine. `refused`: the machine or kitshn said no. `failed`: no answer
 * from the machine, or it was not ready. `count`: the attempts in a row with this outcome.
 */
export interface PairAttempt {
  readonly outcome: "paired" | "refused" | "failed";
  readonly count: number;
  readonly atMs: number;
}

export function nextPairAttempt(
  previous: PairAttempt | undefined,
  outcome: PairAttempt["outcome"],
  atMs: number,
): PairAttempt {
  return { outcome, count: previous?.outcome === outcome ? previous.count + 1 : 1, atMs };
}

/** A session refused again right after a pairing waits too, so the two never loop. */
function pairDelayMs({ outcome, count }: PairAttempt): number {
  if (outcome === "paired") return LIST_INTERVAL_MS;
  const firstMs = outcome === "refused" ? LIST_INTERVAL_MS : PAIR_RETRY_MIN_MS;
  return Math.min(firstMs * 2 ** (count - 1), PAIR_RETRY_MAX_MS);
}

/**
 * The waiting machines to pair now. Each pairing reaches the site of the machine, a kitshn Worker
 * route. So a machine that the list shows offline is not tried, and one that was tried waits
 * `pairDelayMs`. A machine that was never tried, for example after a join, pairs now.
 */
export function pairsDue(input: {
  readonly waiting: ReadonlyArray<string>;
  readonly offline: ReadonlySet<string>;
  readonly attempts: ReadonlyMap<string, PairAttempt>;
  readonly nowMs: number;
}): ReadonlyArray<string> {
  return input.waiting.filter((origin) => {
    if (input.offline.has(origin)) return false;
    const attempt = input.attempts.get(origin);
    return attempt === undefined || input.nowMs - attempt.atMs >= pairDelayMs(attempt);
  });
}

/**
 * What still counts when a machine refuses a session. The refusal proves that the machine answers,
 * so earlier failures to reach it do not. Neither does a pairing whose session had time to expire.
 */
export function attemptAfterRefusal(
  attempt: PairAttempt | undefined,
  nowMs: number,
): PairAttempt | undefined {
  if (attempt?.outcome === "failed") return undefined;
  const expired = attempt?.outcome === "paired" && nowMs - attempt.atMs >= LIST_INTERVAL_MS;
  return expired ? undefined : attempt;
}

/** After this many pairings without an answer, the app shows the failure itself. */
const SIGN_IN_TRIES = 3;

/** True while a pairing can still fix a refused session, so the refusal is not final. */
export function signsInAgain(attempt: PairAttempt | undefined): boolean {
  return attempt === undefined || (attempt.outcome === "failed" && attempt.count < SIGN_IN_TRIES);
}
