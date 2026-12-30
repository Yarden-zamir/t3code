/**
 * Fork: per-origin request headers on mobile, such as a Cloudflare Access service token. The
 * catalog store pushes each saved list here, so transports skip a storage round trip. Limit: React
 * Native fetch, expo-image and expo-file-system keep custom headers on a cross-origin redirect, and
 * `redirect: "manual"` does not work. Revisit if a server can redirect to a third party.
 */
import {
  type ConnectionTransientError,
  isCloudflareAccessChallenge,
  type OriginRequestHeaders,
  RequestHeaderStore,
  requestHeaderOrigin,
  requestHeadersForUrl,
} from "@t3tools/client-runtime/connection";
import {
  type ConnectionCatalogDocument,
  setRequestHeadersInCatalog,
} from "@t3tools/client-runtime/platform";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Socket from "effect/socket/Socket";

import * as AppWebSocket from "../native/nativeWebSocket";

let rules: ReadonlyArray<OriginRequestHeaders> = [];

export function setRequestHeaderRules(next: ReadonlyArray<OriginRequestHeaders>): void {
  rules = next;
}

/** The saved headers of each origin, as the catalog store last pushed them. */
export function requestHeaderRules(): ReadonlyArray<OriginRequestHeaders> {
  return rules;
}

/** The store of the headers, kept in the connection catalog of `storage.ts`. */
export function makeRequestHeaderStore(catalog: {
  readonly read: Effect.Effect<ConnectionCatalogDocument, ConnectionTransientError>;
  readonly update: (
    transform: (document: ConnectionCatalogDocument) => ConnectionCatalogDocument,
  ) => Effect.Effect<void, ConnectionTransientError>;
}) {
  return RequestHeaderStore.of({
    get: Effect.fn("RequestHeaderStore.get")(function (origin) {
      return catalog.read.pipe(
        Effect.map(
          (document) =>
            document.requestHeaders.find((value) => value.origin === origin)?.headers ?? [],
        ),
      );
    }),
    set: Effect.fn("RequestHeaderStore.set")(function (origin, headers) {
      return catalog.update((document) => setRequestHeadersInCatalog(document, origin, headers));
    }),
  });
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

/** Wraps `send` to add the headers of the request origin and record Access logins. */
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
        init?.headers ?? (input instanceof Request ? input.headers : undefined),
      );
      for (const header of extra) headers.set(header.name, header.value);
      response = await send(input, { ...init, headers });
    }
    const origin = requestHeaderOrigin(url);
    if (origin !== null) {
      if (isCloudflareAccessResponse(response)) challengedOrigins.add(origin);
      else challengedOrigins.delete(origin);
    }
    return response;
  };

export const fetchWithRequestHeaders = addRequestHeadersTo((input, init) => fetch(input, init));

// React Native's WebSocket takes handshake headers as a third argument. The DOM
// type this project compiles against does not declare it.
type ReactNativeWebSocketConstructor = new (
  url: string,
  protocols: string | Array<string> | null,
  options: { readonly headers: Record<string, string> },
) => WebSocket;

function normalizeWebSocketOptions(options?: Socket.WebSocketConstructorOptions): {
  readonly protocols: string | Array<string> | undefined;
  readonly headers: Record<string, string> | undefined;
} {
  if (options === undefined) return { protocols: undefined, headers: undefined };
  if (typeof options === "string") return { protocols: options, headers: undefined };
  if (Array.isArray(options)) return { protocols: [...options], headers: undefined };
  const protocols =
    options.protocols === undefined
      ? undefined
      : typeof options.protocols === "string"
        ? options.protocols
        : [...options.protocols];
  const headers =
    options.headers === undefined || Object.keys(options.headers).length === 0
      ? undefined
      : { ...options.headers };
  return { protocols, headers };
}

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

// Adds the headers of the URL origin and forwards caller-supplied handshake headers (such as
// direct bearer auth on Android). Limit: the iOS native socket takes no handshake headers, so a
// socket with headers keeps the React Native socket without compression until the native module
// accepts headers.
export const layerWebSocketConstructor = Layer.effect(
  Socket.WebSocketConstructor,
  Effect.gen(function* () {
    const construct = yield* Socket.WebSocketConstructor;
    return (url: string, options?: Socket.WebSocketConstructorOptions) => {
      const { protocols, headers: callHeaders } = normalizeWebSocketOptions(options);
      const headers = mergeWebSocketHeaders(requestHeadersRecord(url), callHeaders);
      if (headers === undefined) return construct(url, protocols);
      const NativeWebSocket = globalThis.WebSocket as unknown as ReactNativeWebSocketConstructor;
      return new NativeWebSocket(url, protocols ?? null, { headers });
    };
  }),
).pipe(Layer.provide(AppWebSocket.layer));
