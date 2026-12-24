import { AuthGrantScope } from "@t3tools/contracts/auth";
import * as Schema from "effect/Schema";

const isGrantScope = Schema.is(AuthGrantScope);
const APP_SCHEME = /^t3code(?:-[a-z]+)?:$/;

export interface PrefilledPairingLinkIntent {
  readonly label: string | null;
  readonly scopes: ReadonlyArray<AuthGrantScope>;
  readonly unknownScopes: ReadonlyArray<string>;
}

/**
 * Parse comma- or space-separated scope tokens from a URL search parameter.
 * Known grantable scopes are deduplicated in order; unknown tokens are reported separately.
 */
export function parsePrefilledPairingScopes(raw: string | null | undefined): {
  readonly scopes: ReadonlyArray<AuthGrantScope>;
  readonly unknownScopes: ReadonlyArray<string>;
} {
  if (!raw) return { scopes: [], unknownScopes: [] };
  const scopes: AuthGrantScope[] = [];
  const unknownScopes: string[] = [];
  const seen = new Set<string>();
  for (const part of raw.split(/[\s,]+/)) {
    const token = part.trim();
    if (!token || seen.has(token)) continue;
    seen.add(token);
    if (isGrantScope(token)) {
      scopes.push(token);
    } else {
      unknownScopes.push(token);
    }
  }
  return { scopes, unknownScopes };
}

/**
 * Build a URL (web or desktop `t3code://`) that opens Settings > Access with the Create pairing
 * link dialog prefilled with label and scopes, similar to GitHub's prefilled token URLs.
 */
export function buildPrefilledPairingLink(input: {
  readonly origin?: string;
  readonly scheme?: string;
  readonly label?: string;
  readonly scopes: ReadonlyArray<AuthGrantScope>;
  readonly environmentId?: string;
}): string {
  const params = new URLSearchParams();
  params.set("createLink", "1");
  const trimmedLabel = input.label?.trim();
  if (trimmedLabel) params.set("label", trimmedLabel);
  if (input.scopes.length > 0) params.set("scopes", input.scopes.join(","));
  if (input.environmentId?.trim()) params.set("machine", input.environmentId.trim());
  if (input.origin) {
    const url = new URL("/settings/access", input.origin);
    url.search = params.toString();
    return url.toString();
  }
  const scheme = input.scheme ?? "t3code";
  return `${scheme}://settings/access?${params.toString()}`;
}

/**
 * Parse a `t3code://settings/access?...` (or `t3code-dev://settings/access?...`) deep link into an
 * in-app path for the desktop coordinator.
 */
export function readPrefilledPairingAppPath(rawUrl: string): string | null {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return null;
  }
  if (!APP_SCHEME.test(url.protocol)) return null;
  const normalizedPath = url.pathname.replace(/\/+$/, "");
  if (url.host === "settings" && normalizedPath === "/access") {
    return `/settings/access${url.search}`;
  }
  return null;
}

export function readPrefilledPairingIntent(search: {
  readonly createLink?: unknown;
  readonly label?: unknown;
  readonly scopes?: unknown;
}): PrefilledPairingLinkIntent | null {
  const wantsOpen =
    search.createLink === true ||
    search.createLink === 1 ||
    search.createLink === "1" ||
    search.createLink === "true" ||
    (typeof search.scopes === "string" && search.scopes.trim().length > 0);
  if (!wantsOpen) return null;
  const label =
    typeof search.label === "string" && search.label.trim() ? search.label.trim() : null;
  const parsed = parsePrefilledPairingScopes(
    typeof search.scopes === "string" ? search.scopes : null,
  );
  return {
    label,
    scopes: parsed.scopes,
    unknownScopes: parsed.unknownScopes,
  };
}
