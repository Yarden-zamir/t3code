/**
 * Fork: prefixes on the credentials this server hands out, so secret scanners and transcript
 * masking can find them by pattern. The prefix is only on the wire: stores keep the bare value,
 * and the server accepts both forms (people type bare pairing codes).
 */
export const PAIRING_CREDENTIAL_PREFIX = "t3code-pairing-credential-";
export const ACCESS_TOKEN_PREFIX = "t3code-access-token-";
export const KITSHN_APP_ACCESS_TOKEN_PREFIX = "t3code-kitshn-app-access-token-";
export const KITSHN_APP_REFRESH_TOKEN_PREFIX = "t3code-kitshn-app-refresh-token-";

/** The value without `prefix`, matched without regard to case; other values unchanged. */
export const stripCredentialPrefix = (value: string, prefix: string): string =>
  value.length > prefix.length && value.slice(0, prefix.length).toLowerCase() === prefix
    ? value.slice(prefix.length)
    : value;
