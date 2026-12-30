/**
 * Fork: what "Add environment" does before it pairs. A kitshn device invite enrolls this phone and
 * pairs all its machines. For any other address, a service token from the form is saved first, and
 * put back when the pairing fails.
 */
import { requestHeaderOrigin } from "@t3tools/client-runtime/connection";
import {
  type AccessTokenForm,
  accessTokenFromForm,
} from "@t3tools/client-runtime/fork/accessToken";
import { requestAppTokenSync, saveEnrollment } from "@t3tools/client-runtime/fork/appTokenRepair";
import { enrollWithDeviceInvite } from "@t3tools/client-runtime/fork/deviceEnroll";
import {
  type DeviceInvite,
  exchangeDeviceInvite,
  parseDeviceInvite,
} from "@t3tools/client-runtime/fork/deviceInvite";
import { createInvitePairingCommand } from "@t3tools/client-runtime/fork/invitePairing";
import { runAtomCommand, squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Cause from "effect/Cause";
import { msg } from "gt-i18n";

import {
  appTokenStateAtom,
  issueMachinePairingCredential,
  kitshnTransport,
  saveAppTokenState,
} from "../../connection/forkAppToken.ts";
import { accessTokenStore } from "../../connection/forkRequestHeaderCommands.ts";
import { m } from "../../i18n/messages.ts";
import { SENDS_REQUEST_HEADERS } from "../../platform/forkFetch.ts";
import { t3Platform } from "../../platform/native.ts";
import { connectionAtomRuntime } from "../../connection/runtime.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { buildPairingUrl } from "../settings/pairing.ts";
import { routeRefusal } from "./forkInviteRoute.ts";

const pairInvitedMachine = createInvitePairingCommand(
  connectionAtomRuntime,
  "nitro",
  () => appAtomRegistry.get(appTokenStateAtom).appTokenRemovedOrigins ?? [],
);

type Outcome =
  | { readonly _tag: "Success" }
  | { readonly _tag: "Failure"; readonly cause: Cause.Cause<unknown> };

const failure = (message: string): Outcome => ({
  _tag: "Failure",
  cause: Cause.fail(new Error(message)),
});

async function enroll(invite: DeviceInvite): Promise<Outcome> {
  // The old app of the same phone can be on the map too, so the name says which app this is.
  const name = `${t3Platform().getAppBuild().deviceName} · T3 Nitro`;
  let result: Awaited<ReturnType<typeof enrollWithDeviceInvite>>;
  try {
    result = await enrollWithDeviceInvite(invite, {
      exchange: (next) => exchangeDeviceInvite(next, name, kitshnTransport),
      saveToken: async (origin, token) => {
        const saved = await accessTokenStore.update(origin, () => token);
        if ("error" in saved) throw new Error(m(saved.error));
      },
      saveClient: (client, machines) =>
        saveEnrollment(
          {
            readState: () => appAtomRegistry.get(appTokenStateAtom),
            saveState: saveAppTokenState,
          },
          client,
          machines,
        ),
      pair: async (machine) => {
        const credential = await issueMachinePairingCredential(machine.origin);
        const paired = await runAtomCommand(
          appAtomRegistry,
          pairInvitedMachine,
          buildPairingUrl(machine.origin, credential),
        );
        if (paired._tag !== "Success") throw squashAtomCommandFailure(paired);
      },
    });
  } catch (cause) {
    return failure(cause instanceof Error ? cause.message : String(cause));
  }
  // The saved token stays: the repair pairs the machines that failed or that come later.
  requestAppTokenSync();
  if (result.failed.length === 0 && result.paired.length > 0) return { _tag: "Success" };
  if (result.failed.length === 0) {
    return failure(
      m(
        msg`"${{ name: result.name }}" has no machines yet. Share T3 app cards with it on the kitshn map; this phone then adds them by itself.`,
      ),
    );
  }
  return failure(
    [
      m(
        msg`Paired: ${{ machines: result.paired.join(", ") || m(msg({ context: "no machines were paired" })`none`) }}.`,
      ),
      ...result.failed.map((entry) => `${entry.name}: ${entry.reason}`),
      ...(result.failed.some((entry) => !entry.byHand)
        ? [m(msg("This phone keeps the app token and tries the other machines again by itself."))]
        : []),
    ].join("\n"),
  );
}

/** Pairs with `pairingUrl` through `pair`, after what the fork does first. */
export async function pairWithAccess(
  pairingUrl: string,
  form: AccessTokenForm,
  pair: () => Promise<Outcome>,
  routeFor?: EnvironmentId,
): Promise<Outcome> {
  const invite = parseDeviceInvite(pairingUrl);
  const refusal = routeRefusal(pairingUrl, routeFor, m);
  if (refusal !== null) return failure(refusal);
  if (invite !== null && !SENDS_REQUEST_HEADERS) {
    return failure(m(msg("This app cannot use a kitshn invite on iPhone and iPad yet.")));
  }
  if (invite !== null) return enroll(invite);
  const parsed = accessTokenFromForm(form);
  if ("error" in parsed) return failure(m(parsed.error));
  const origin = requestHeaderOrigin(buildPairingUrl(pairingUrl, "origin"));
  const { token } = parsed;
  if (token === null || origin === null) return pair();
  const saved = await accessTokenStore.update(origin, () => token);
  if ("error" in saved) return failure(m(saved.error));
  const outcome = await pair();
  if (outcome._tag === "Failure") {
    const error = await accessTokenStore.write(origin, saved.previous);
    if (error !== null) {
      return failure(
        `${m(msg("The pairing failed, and the saved service token could not be removed."))} ${m(error)}`,
      );
    }
  }
  return outcome;
}
