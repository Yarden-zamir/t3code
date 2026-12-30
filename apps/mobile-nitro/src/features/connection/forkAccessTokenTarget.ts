import { requestHeaderOrigin } from "@t3tools/client-runtime/connection";
import { isCloudflareAccessChallenged } from "@t3tools/client-runtime/fork/requestHeaderRules";

import { buildPairingUrl } from "../settings/pairing.ts";

/** Fork: the origin that "Add environment" pairs with, for the address of its form. */
const formOrigin = (host: string) => requestHeaderOrigin(buildPairingUrl(host, "origin"));

/** Fork: whether a link, not typing, took the form to another address than the token is for. */
export const accessTokenBelongsElsewhere = (
  before: { readonly host: string; readonly linkKey: number },
  now: { readonly host: string; readonly linkKey: number },
): boolean => before.linkKey !== now.linkKey && formOrigin(before.host) !== formOrigin(now.host);

/** Fork: whether the last answer from the address was the login page of an access gate. */
export const asksForAccessToken = (host: string) =>
  isCloudflareAccessChallenged(buildPairingUrl(host, "origin"));
