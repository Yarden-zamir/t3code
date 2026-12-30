// oxlint-disable effecttsgo/global-timers -- plain promises: both apps call these outside Effect.
/**
 * Fork: the requests of a phone with a kitshn device invite (K-1601). The invite gives the app its
 * own Cloudflare Access service token and its machines. The app keeps the token as request headers
 * for each machine origin and for kitshn, then pairs with each machine through
 * `/api/auth/cloudflare-access/pairing-credential`.
 */
import { AuthPairingCredentialResult } from "@t3tools/contracts/auth";
import * as Schema from "effect/Schema";

import type { DeviceTransport } from "./deviceInvite.ts";
import {
  addRequestHeadersTo,
  isCloudflareAccessChallenged,
  requestHeaderOrigin,
} from "./requestHeaderRules.ts";

const decodePairingCredential = Schema.decodeUnknownSync(
  Schema.toCodecJson(AuthPairingCredentialResult),
);

const KITSHN_TIMEOUT_MS = 20_000;

/**
 * Calls kitshn directly: the phone has no CORS. `send` must not add the saved headers itself: a
 * request here carries the token that it tries, which is not always the saved one.
 */
export const makeKitshnTransport =
  (send: typeof fetch): DeviceTransport =>
  async (request) => {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), KITSHN_TIMEOUT_MS);
    try {
      const response = await send(request.url, {
        method: request.method,
        headers: request.headers,
        ...(request.body === undefined ? {} : { body: request.body }),
        signal: controller.signal,
      });
      return {
        status: response.status,
        contentType: response.headers.get("content-type") ?? "",
        body: await response.text(),
        finalUrl: response.url || request.url,
      };
    } finally {
      clearTimeout(timeout);
    }
  };

// Right after an enroll, Access may not accept the new token yet, and the machine
// may not know the new client until the portal's desired state reaches it.
const PAIRING_RETRY_DELAYS_MS = [1_000, 3_000, 6_000];

/**
 * A one-use pairing credential from a machine. Needs the token headers saved for
 * its origin; `send` is the plain fetch. Retries a refusal a few times, for a token that is still new.
 */
export async function issueMachinePairingCredential(
  send: typeof fetch,
  origin: string,
): Promise<string> {
  const sendWithHeaders = addRequestHeadersTo(send);
  for (let attempt = 0; ; attempt++) {
    const response = await sendWithHeaders(
      `${origin}/api/auth/cloudflare-access/pairing-credential`,
      { method: "POST" },
    );
    // fetch follows the login redirect of a gate, so a refused token can end as a 200 login page.
    const answeredElsewhere =
      response.url !== "" && requestHeaderOrigin(response.url) !== requestHeaderOrigin(origin);
    const refused =
      response.status === 401 ||
      response.status === 403 ||
      answeredElsewhere ||
      isCloudflareAccessChallenged(origin);
    if (response.ok && !refused) return decodePairingCredential(await response.json()).credential;
    // Right after sleep, the machine or its tunnel answers 5xx until kitshn is back.
    const notReady = response.status >= 500;
    const delay = PAIRING_RETRY_DELAYS_MS[attempt];
    if ((refused || notReady) && delay !== undefined) {
      await new Promise((resolve) => setTimeout(resolve, delay));
      continue;
    }
    const status = response.ok ? "Cloudflare Access login" : response.status;
    throw new Error(
      refused
        ? `The machine refused this phone (${status}). Cloudflare Access may not accept the new token yet, or the machine runs a version without app invites; update it, then use a new invite.`
        : notReady
          ? `The machine is not ready yet (${response.status}).`
          : `The machine refused this phone (${response.status}).`,
    );
  }
}
