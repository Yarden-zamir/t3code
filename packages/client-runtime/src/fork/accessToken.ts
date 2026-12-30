/** Fork: how the mobile apps edit the Cloudflare Access service token of one server origin. */
import { msg } from "gt-i18n";

import {
  type CloudflareAccessServiceToken,
  cloudflareAccessServiceToken,
  type RequestHeader,
  requestHeadersError,
  withCloudflareAccessServiceToken,
} from "../connection/requestHeaders.ts";

/** After an address changed from `https:` to `http:`. */
export const HEADERS_STAYED_MESSAGE = msg(
  "The service token stays at the old address, because the new one is not encrypted. The new address has no token.",
);

export interface AccessTokenForm {
  readonly clientId: string;
  readonly clientSecret: string;
}

export const EMPTY_ACCESS_TOKEN_FORM: AccessTokenForm = { clientId: "", clientSecret: "" };

/** The token to store (null removes it), or an error message for the user. */
export function accessTokenFromForm(
  form: AccessTokenForm,
): { readonly token: CloudflareAccessServiceToken | null } | { readonly error: string } {
  const clientId = form.clientId.trim();
  const clientSecret = form.clientSecret.trim();
  if ((clientId === "") !== (clientSecret === "")) {
    return { error: msg("Enter both the Client ID and the Client Secret, or neither.") };
  }
  return { token: clientId === "" ? null : { clientId, clientSecret } };
}

export type AccessTokenUpdate = (
  current: CloudflareAccessServiceToken | null,
) => CloudflareAccessServiceToken | null;

/** Reads and writes the service token of one origin, keeping its other headers. */
export function makeAccessTokenStore(headers: {
  /** Null when the saved headers cannot be read. */
  readonly read: (origin: string) => Promise<ReadonlyArray<RequestHeader> | null>;
  /** Whether the headers were saved. */
  readonly save: (origin: string, next: ReadonlyArray<RequestHeader>) => Promise<boolean>;
}) {
  /** Returns an error message, or null once saved. */
  const write = async (
    origin: string,
    next: ReadonlyArray<RequestHeader>,
  ): Promise<string | null> => {
    const error = requestHeadersError(next);
    if (error !== null) return error;
    return (await headers.save(origin, next)) ? null : msg("Could not save the service token.");
  };
  return {
    write,
    /** Applies `change` to the saved token. Returns the headers before it, or an error. */
    update: async (
      origin: string,
      change: AccessTokenUpdate,
    ): Promise<
      { readonly previous: ReadonlyArray<RequestHeader> } | { readonly error: string }
    > => {
      const current = await headers.read(origin);
      if (current === null) return { error: msg("Could not read the saved headers.") };
      const next = change(cloudflareAccessServiceToken(current));
      const error = await write(origin, withCloudflareAccessServiceToken(current, next));
      return error === null ? { previous: current } : { error };
    },
  };
}
