/**
 * Fork: the per-origin request headers of a mobile app. It loads before the globals of the Nitro app
 * are complete, so it must not import Effect. Limit: only Android's Nitro fetch drops the headers
 * when a redirect leaves the origin; React Native's fetch and loaders keep them.
 */
import type { OriginRequestHeaders, RequestHeader } from "../connection/requestHeaders.ts";

/**
 * The http(s) origin that request headers for `url` are stored under. A
 * WebSocket URL maps to the origin of its HTTP scheme. Returns null for any
 * other scheme or an unparsable URL.
 */
export function requestHeaderOrigin(url: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  const protocol =
    parsed.protocol === "ws:" ? "http:" : parsed.protocol === "wss:" ? "https:" : parsed.protocol;
  if (protocol !== "http:" && protocol !== "https:") return null;
  // `host` omits the default port of the original scheme, which is also the
  // default port of the mapped scheme (ws/http 80, wss/https 443).
  return `${protocol}//${parsed.host}`;
}

/** The headers for the origin of `url`. Other origins never get them. */
export function requestHeadersForUrl(
  rules: ReadonlyArray<OriginRequestHeaders>,
  url: string,
): ReadonlyArray<RequestHeader> {
  const origin = requestHeaderOrigin(url);
  if (origin === null) return [];
  return rules.find((rule) => rule.origin === origin)?.headers ?? [];
}

function headerValues(
  headers: Readonly<Record<string, string | ReadonlyArray<string>>>,
  name: string,
): ReadonlyArray<string> {
  const values: string[] = [];
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() !== name) continue;
    if (typeof value === "string") values.push(value);
    else values.push(...value);
  }
  return values;
}

function isCloudflareAccessHost(url: string): boolean {
  try {
    return new URL(url).hostname.endsWith(".cloudflareaccess.com");
  } catch {
    return false;
  }
}

/**
 * True when a response is Cloudflare Access asking for a login: a redirect
 * to `*.cloudflareaccess.com`, or a 401/403 that carries `cf-access-*` headers.
 */
export function isCloudflareAccessChallenge(
  statusCode: number,
  headers: Readonly<Record<string, string | ReadonlyArray<string>>>,
): boolean {
  if (statusCode >= 300 && statusCode < 400) {
    return headerValues(headers, "location").some(isCloudflareAccessHost);
  }
  if (statusCode === 401 || statusCode === 403) {
    return Object.keys(headers).some((name) => name.toLowerCase().startsWith("cf-access-"));
  }
  return false;
}

let rules: ReadonlyArray<OriginRequestHeaders> = [];

export function setRequestHeaderRules(next: ReadonlyArray<OriginRequestHeaders>): void {
  rules = next;
}

/** The saved headers of each origin, as the catalog store last pushed them. */
export function requestHeaderRules(): ReadonlyArray<OriginRequestHeaders> {
  return rules;
}

function requestUrl(input: RequestInfo | URL): string {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.href;
  return input.url;
}

function isCloudflareAccessResponse(response: Response): boolean {
  // fetch follows the login redirect, so the challenge shows as the final URL.
  // React Native does not set `response.redirected`, so only the URL counts.
  try {
    if (new URL(response.url).hostname.endsWith(".cloudflareaccess.com")) return true;
  } catch {
    // An empty or unparsable final URL is not a Cloudflare login.
  }
  const { status } = response;
  // Only a redirect, 401 or 403 can be a challenge; skip copying the headers otherwise.
  if (!(status >= 300 && status < 400) && status !== 401 && status !== 403) return false;
  return isCloudflareAccessChallenge(status, Object.fromEntries(response.headers));
}

/** The headers for the origin of `url` as a record, or undefined when it has none. */
export function requestHeadersRecord(url: string): Record<string, string> | undefined {
  const extra = requestHeadersForUrl(rules, url);
  if (extra.length === 0) return undefined;
  return Object.fromEntries(extra.map((header) => [header.name, header.value]));
}

/**
 * An image source with the headers of its origin. Native image loaders bypass
 * fetch, so they need the headers in the source itself.
 */
export function withRequestHeaders<Source extends { readonly uri: string }>(
  source: Source,
): Source | (Source & { readonly headers: Record<string, string> }) {
  const headers = requestHeadersRecord(source.uri);
  return headers === undefined ? source : { ...source, headers };
}

// Origins whose last response was a Cloudflare Access login. The request still
// fails as before; screens read this to say why and to offer the token fields.
const challengedOrigins = new Set<string>();

/** True when the last response from the origin of `url` was a Cloudflare Access login. */
export function isCloudflareAccessChallenged(url: string): boolean {
  const origin = requestHeaderOrigin(url);
  return origin !== null && challengedOrigins.has(origin);
}

let loginPageMessage = () =>
  "The login page of the access gate answered instead of the machine. Check its access token.";

/** Sets the text of `LoginPageError` in the language of the app, which loads later than this. */
export function setLoginPageMessage(message: () => string): void {
  loginPageMessage = message;
}

/** A gate answered with its login page. No caller may take that page for a file or an answer. */
// oxlint-disable-next-line effecttsgo/extends-native-error -- a plain fetch throws it, and this module loads before Effect.
export class LoginPageError extends Error {
  override readonly name = "LoginPageError";
}

/** A successful page of a gate, for an origin that sends headers or from Cloudflare Access. */
function isLoginPage(response: Response, origin: string, sentHeaders: boolean): boolean {
  if (!response.ok) return false;
  const answeredBy = requestHeaderOrigin(response.url);
  return (
    isCloudflareAccessResponse(response) ||
    (sentHeaders && answeredBy !== null && answeredBy !== origin)
  );
}

/**
 * Wraps `send` to add the headers of the request origin and record Access logins. A login page
 * that a redirect led to is an error, so that nobody shows, saves or caches it.
 */
export const addRequestHeadersTo =
  (send: typeof fetch): typeof fetch =>
  async (input, init) => {
    const url = requestUrl(input);
    const extra = requestHeadersForUrl(rules, url);
    let response: Response;
    if (extra.length === 0) {
      response = await send(input, init);
    } else {
      const headers = new Headers(
        init?.headers ??
          (typeof Request !== "undefined" && input instanceof Request ? input.headers : undefined),
      );
      for (const header of extra) headers.set(header.name, header.value);
      response = await send(input, { ...init, headers });
    }
    const origin = requestHeaderOrigin(url);
    if (origin !== null) {
      const loginPage = isLoginPage(response, origin, extra.length > 0);
      if (loginPage || isCloudflareAccessResponse(response)) challengedOrigins.add(origin);
      else challengedOrigins.delete(origin);
      if (loginPage) throw new LoginPageError(loginPageMessage());
    }
    return response;
  };

/**
 * Merges per-origin headers with per-call headers (caller wins case-insensitively so T3's own
 * Authorization bearer header is never shadowed by an origin rule; HTTP fetch still lets origin
 * rules set headers for non-bearer proxy auth).
 */
export function mergeWebSocketHeaders(
  originHeaders: Record<string, string> | undefined,
  callHeaders: Record<string, string> | undefined,
): Record<string, string> | undefined {
  if (originHeaders === undefined) return callHeaders;
  if (callHeaders === undefined) return originHeaders;
  const callLower = new Set(Object.keys(callHeaders).map((name) => name.toLowerCase()));
  const merged: Record<string, string> = {};
  for (const [name, value] of Object.entries(originHeaders)) {
    if (!callLower.has(name.toLowerCase())) merged[name] = value;
  }
  for (const [name, value] of Object.entries(callHeaders)) {
    merged[name] = value;
  }
  return merged;
}
