/**
 * Fork: the decisions of the app token repair (appTokenRepair.ts).
 * An app token client is a phone that a portal invite enrolled
 * (MM-913); it reaches each machine with its own Cloudflare Access service token.
 */
import {
  type CloudflareAccessServiceToken,
  cloudflareAccessServiceToken,
  type OriginRequestHeaders,
  withCloudflareAccessServiceToken,
} from "../connection/requestHeaders.ts";
import type { Marked } from "../errors/translatable.ts";
import type { DeviceMachineList } from "./deviceInvite.ts";
import type { ClientMachine } from "@t3tools/contracts/machineMap";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Stream from "effect/Stream";
import { msg } from "gt-i18n";

/**
 * A session that the machine refused: the level of the client changed, its arrow expired, the
 * pause ended, `clientAccess` changed, or the 7-day sweep ended an idle session (MM-912, MM-921,
 * MM-1305). Only a new pairing helps. The pause itself is not a refusal: it keeps the session.
 */
interface SessionState {
  readonly phase: string;
  readonly lastFailure?: { readonly reason: string; readonly failureCause?: string } | null;
}

export function isRefusedSession(state: SessionState): boolean {
  return (
    state.phase === "blocked" &&
    state.lastFailure?.reason === "authentication" &&
    // A new pairing does not set a wrong clock right.
    state.lastFailure.failureCause !== "clock_skew"
  );
}

/** Discovery can finish after the last refusal. Only a change for this machine wakes its watcher. */
export function sessionRepairRequests<E>(
  environmentId: EnvironmentId,
  states: Stream.Stream<SessionState, E>,
  origins: Stream.Stream<ReadonlyMap<EnvironmentId, string>>,
) {
  return states.pipe(
    Stream.zipLatest(
      origins.pipe(
        Stream.map((map) => map.get(environmentId)),
        Stream.changes,
      ),
    ),
    Stream.filter(([state]) => isRefusedSession(state)),
    Stream.map(([, origin]) => origin),
    Stream.filter((origin) => origin !== undefined),
  );
}

/** The pause before the next repair of one environment, like the sibling backoff of MM-922. */
export function repairDelayMs(failures: number): number {
  const first = 30_000;
  const max = 10 * 60_000;
  return Math.min(max, first * 2 ** Math.max(0, failures - 1));
}

/** The origins that hold the service token with this client id: the app token origins. */
export function appTokenOrigins(
  rules: ReadonlyArray<OriginRequestHeaders>,
  tokenClientId: string,
): ReadonlySet<string> {
  return new Set(
    rules
      .filter((rule) => cloudflareAccessServiceToken(rule.headers)?.clientId === tokenClientId)
      .map((rule) => rule.origin),
  );
}

/**
 * The headers to save after kitshn answered with machines: each of `origins` (the listed machines
 * and kitshn's own) gets the token that opened the list, also an origin without saved headers, as
 * a device invite saves it. An origin that the list does not name keeps its headers.
 */
export function deviceTokenWrites(
  rules: ReadonlyArray<OriginRequestHeaders>,
  origins: ReadonlySet<string>,
  token: CloudflareAccessServiceToken,
): ReadonlyArray<OriginRequestHeaders> {
  return [...origins].flatMap((origin) => {
    const headers = rules.find((rule) => rule.origin === origin)?.headers ?? [];
    if (cloudflareAccessServiceToken(headers)?.clientId === token.clientId) return [];
    return [{ origin, headers: withCloudflareAccessServiceToken(headers, token) }];
  });
}

/** A saved environment that reaches a machine origin with the app token. */
export interface AppTokenEnvironment {
  readonly environmentId: EnvironmentId;
  readonly origin: string;
  readonly enabled: boolean;
}

export interface MachineSyncPlan {
  /** Saved machines available to pair again if T3 refuses their session. */
  readonly repairOrigins: ReadonlyMap<EnvironmentId, string>;
  /** Machines that the portal lists and that no saved environment reaches: pair with them. */
  readonly pair: ReadonlyArray<ClientMachine>;
  /** The same, but offline now. A later list pairs them. */
  readonly offline: ReadonlyArray<ClientMachine>;
  /** Environments of machines that kitshn no longer lists for this phone. */
  readonly disable: ReadonlyArray<EnvironmentId>;
  /** Environments that the repair disabled before and that the portal lists again. */
  readonly enable: ReadonlyArray<EnvironmentId>;
}

/**
 * Compares the machines of kitshn's `GET /device/machines` (K-1601) with the saved environments. The
 * repair disables an environment instead of removing it: a removal also deletes the saved token
 * of its origin, and the app could not pair again. It enables only what it disabled itself.
 */
export function planMachineSync(input: {
  readonly machines: ReadonlyArray<ClientMachine>;
  readonly saved: ReadonlyArray<AppTokenEnvironment>;
  readonly disabledByRepair: ReadonlySet<EnvironmentId>;
  /** Machines that somebody removed here. They stay removed until somebody adds them again. */
  readonly removedOrigins?: ReadonlySet<string>;
  /** Every listed origin, also one that is not used. Such an entry says nothing about access. */
  readonly ignoredOrigins?: ReadonlySet<string | null>;
}): MachineSyncPlan {
  const listed = new Set(input.machines.map((machine) => machine.origin));
  const repairOrigins = new Map<EnvironmentId, string>();
  // An empty list says nothing about access, for example before cards have addresses.
  if (listed.size === 0) return { pair: [], offline: [], disable: [], enable: [], repairOrigins };
  const available = new Set(
    input.machines.filter((machine) => machine.online !== false).map((machine) => machine.origin),
  );
  for (const { environmentId, origin, enabled } of input.saved) {
    if (available.has(origin) && (enabled || input.disabledByRepair.has(environmentId))) {
      repairOrigins.set(environmentId, origin);
    }
  }
  const savedOrigins = new Set(input.saved.map((environment) => environment.origin));
  const unsaved = input.machines.filter(
    (machine) => !savedOrigins.has(machine.origin) && !input.removedOrigins?.has(machine.origin),
  );
  return {
    repairOrigins,
    pair: unsaved.filter((machine) => available.has(machine.origin)),
    offline: unsaved.filter((machine) => !available.has(machine.origin)),
    disable: input.saved
      .filter(
        (environment) =>
          environment.enabled &&
          !listed.has(environment.origin) &&
          !input.ignoredOrigins?.has(environment.origin),
      )
      .map((environment) => environment.environmentId),
    enable: input.saved
      .filter(
        (environment) =>
          !environment.enabled &&
          listed.has(environment.origin) &&
          input.disabledByRepair.has(environment.environmentId),
      )
      .map((environment) => environment.environmentId),
  };
}

// The action comes first, because the lists cut a long reason after a few words.
export const TOKEN_REFUSED_MESSAGE = msg(
  "Add this phone on the kitshn map again: kitshn refused its device token.",
);

export const REPAIRING_MESSAGE = msg("Pairing again with the app token of this phone...");

export const NO_ACCESS_MESSAGE = msg(
  "No access to this machine now. Share its T3 app card with this phone on the kitshn map.",
);

export const newAddressMessage = (origin: string) =>
  msg`kitshn lists this machine at a new address, ${{ address: origin }}. Open this machine in Settings > Environments and use "Add route" with it.`;

export const EMPTY_LIST_MESSAGE = msg(
  "kitshn lists no machines for this phone yet. The saved machines stay as they are.",
);

/** What the list says about the machine itself. It holds also while the machine is connected. */
export const isMachineNotice = (message: Marked): boolean =>
  message === NO_ACCESS_MESSAGE || typeof message !== "string";

export function clearedByMachineList(error: Marked, canRepair: boolean): boolean {
  return (
    error === TOKEN_REFUSED_MESSAGE ||
    error === EMPTY_LIST_MESSAGE ||
    (canRepair && error !== REPAIRING_MESSAGE)
  );
}

/**
 * K-1601: the saved service tokens to read kitshn's machine list with, newest first, each once.
 * A rule saved later is newer, and the token saved for kitshn's own origin comes first. So a
 * phone that holds an old portal token reads its list with the token of its device invite.
 */
export function deviceTokensNewestFirst(
  rules: ReadonlyArray<OriginRequestHeaders>,
  kitshnOrigin: string | null,
): ReadonlyArray<{ readonly origin: string; readonly token: CloudflareAccessServiceToken }> {
  const newestFirst = [...rules]
    .reverse()
    .sort(
      (left, right) => Number(right.origin === kitshnOrigin) - Number(left.origin === kitshnOrigin),
    );
  const seen = new Set<string>();
  return newestFirst.flatMap((rule) => {
    const token = cloudflareAccessServiceToken(rule.headers);
    if (token === null || seen.has(token.clientId)) return [];
    seen.add(token.clientId);
    return [{ origin: rule.origin, token }];
  });
}

export type DeviceListAnswer =
  | {
      readonly _tag: "machines";
      readonly machinesUrl: string;
      readonly token: CloudflareAccessServiceToken;
      readonly machines: ReadonlyArray<ClientMachine>;
    }
  | { readonly _tag: "refused" }
  | { readonly _tag: "none" };

/**
 * Reads the machine list with each candidate token in turn and keeps the first list with
 * machines. An empty list falls through, because kitshn answers an old portal token with one.
 * Without machines, only the answer to the newest token counts: it is the token of this phone.
 */
export async function firstDeviceList(
  candidates: ReadonlyArray<{
    readonly origin: string;
    readonly token: CloudflareAccessServiceToken;
  }>,
  machinesUrlOf: (origin: string) => string | null,
  read: (machinesUrl: string, token: CloudflareAccessServiceToken) => Promise<DeviceMachineList>,
): Promise<DeviceListAnswer> {
  let newest: DeviceListAnswer | null = null;
  for (const { origin, token } of candidates) {
    const machinesUrl = machinesUrlOf(origin);
    if (machinesUrl === null) continue;
    const list = await read(machinesUrl, token);
    const answer: DeviceListAnswer =
      list._tag === "machines"
        ? { _tag: "machines", machinesUrl, token, machines: list.machines }
        : { _tag: list._tag === "refused" ? "refused" : "none" };
    if (answer._tag === "machines" && answer.machines.length > 0) return answer;
    newest ??= answer;
  }
  return newest ?? { _tag: "none" };
}
