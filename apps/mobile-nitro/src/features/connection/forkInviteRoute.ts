import { parseDeviceInvite } from "@t3tools/client-runtime/fork/deviceInvite";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { msg } from "gt-i18n";

import type { MessageResolver } from "../../i18n/messages.ts";

/** Fork: why "Add route" refuses `pairingUrl`, or null. A device invite would pair every machine. */
export const routeRefusal = (
  pairingUrl: string,
  routeFor: EnvironmentId | undefined,
  m: MessageResolver,
): string | null =>
  routeFor === undefined || parseDeviceInvite(pairingUrl) === null
    ? null
    : m(
        msg(
          "This is a kitshn invite for the whole phone, not a route of one machine. Use it in Settings > Environments > Add environment.",
        ),
      );
