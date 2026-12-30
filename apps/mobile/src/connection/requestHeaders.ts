/**
 * Fork: the per-origin request headers on mobile. The rules and the fetch wrapper are shared with
 * the Nitro app (`@t3tools/client-runtime/fork/requestHeaderRules`); the socket is React Native's.
 */
import {
  addRequestHeadersTo,
  mergeWebSocketHeaders,
  requestHeadersRecord,
} from "@t3tools/client-runtime/fork/requestHeaderRules";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Socket from "effect/socket/Socket";

import * as AppWebSocket from "../native/nativeWebSocket";

export {
  addRequestHeadersTo,
  isCloudflareAccessChallenged,
  requestHeadersRecord,
  setRequestHeaderRules,
  withRequestHeaders,
} from "@t3tools/client-runtime/fork/requestHeaderRules";
export { makeRequestHeaderStore } from "@t3tools/client-runtime/fork/requestHeaderStore";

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
