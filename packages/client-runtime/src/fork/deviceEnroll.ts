/** Fork: how an app uses a kitshn device invite (K-1601). */
import {
  type ClientEnrollResponse,
  type ClientMachine,
  t3AppMachines,
} from "@t3tools/contracts/machineMap";

import type { DeviceInvite } from "./deviceInvite.ts";
import { deviceTokenOrigin, originsWithToken, savedToken } from "./kitshnZone.ts";

export interface DeviceEnrollResult {
  readonly name: string;
  readonly paired: ReadonlyArray<string>;
  readonly failed: ReadonlyArray<{
    readonly name: string;
    readonly reason: string;
    /** The app does not try this one again: its token has to be entered by hand. */
    readonly byHand?: true;
  }>;
}

const reasonOf = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause));

/**
 * K-1601: the steps of an invite, with the effects passed in. The token goes first to the origin
 * of the machine list, its home, so a later failure never loses the only copy of the secret. A
 * machine that does not pair stays saved, and the app's machine sync pairs it later.
 */
export async function enrollWithDeviceInvite(
  invite: DeviceInvite,
  deps: {
    readonly exchange: (invite: DeviceInvite) => Promise<ClientEnrollResponse>;
    /** Saves the token for one origin; throws with the reason when it fails. */
    readonly saveToken: (
      origin: string,
      token: ClientEnrollResponse["serviceToken"],
    ) => Promise<void>;
    /** `machines`: the origins that the invite names and that get the token. */
    readonly saveClient: (
      client: { readonly machinesUrl: string; readonly clientId: string },
      machines: ReadonlyArray<string>,
    ) => void;
    /** Pairs with one machine; throws with the reason when it fails. */
    readonly pair: (machine: ClientMachine) => Promise<void>;
  },
): Promise<DeviceEnrollResult> {
  const enrolled = await deps.exchange(invite);
  // The list belongs to the kitshn that answered, so its token goes to no other one.
  const listOrigin = deviceTokenOrigin(enrolled.machinesUrl, invite.exchangeUrl);
  if (listOrigin === null) throw new Error("kitshn sent an invalid machine list URL.");
  // The enrollment is the token at this address, so its addresses are known only before the save.
  const renewed = originsWithToken(enrolled.machinesUrl, savedToken(listOrigin));
  renewed.delete(listOrigin);
  try {
    await deps.saveToken(listOrigin, enrolled.serviceToken);
  } catch (cause) {
    throw new Error(
      `This app could not keep its new token: ${reasonOf(cause)} Ask the owner for a new invite.`,
      { cause },
    );
  }
  const { machines } = t3AppMachines(enrolled);
  deps.saveClient(
    { machinesUrl: enrolled.machinesUrl, clientId: enrolled.clientId },
    machines.flatMap((machine) => deviceTokenOrigin(machine.origin, invite.exchangeUrl) ?? []),
  );

  for (const origin of renewed) {
    // A failure keeps the old token there, which the person can change by hand.
    await deps.saveToken(origin, enrolled.serviceToken).catch(() => undefined);
  }

  const paired: Array<string> = [];
  const failed: Array<DeviceEnrollResult["failed"][number]> = [];
  for (const machine of machines) {
    const origin = deviceTokenOrigin(machine.origin, invite.exchangeUrl);
    if (origin === null) {
      const reason = "It is not in the main zone of this kitshn. Add it by hand with its token.";
      failed.push({ name: machine.name, reason, byHand: true });
      continue;
    }
    try {
      await deps.saveToken(origin, enrolled.serviceToken);
      if (machine.online === false) throw new Error("It is offline now.");
      await deps.pair({ ...machine, origin });
      paired.push(machine.name);
    } catch (cause) {
      failed.push({ name: machine.name, reason: reasonOf(cause) });
    }
  }
  return { name: enrolled.name, paired, failed };
}
