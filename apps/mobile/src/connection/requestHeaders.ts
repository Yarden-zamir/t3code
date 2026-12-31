/**
 * Fork: the per-origin request headers on mobile. The rules and the fetch wrapper are shared with
 * the Nitro app (`@t3tools/client-runtime/fork/requestHeaderRules`). The socket is in
 * `forkWebSocket.ts`, because it loads a native module that most importers do not need.
 */
import {
  addRequestHeadersTo,
  mergeWebSocketHeaders,
  requestHeadersRecord,
} from "@t3tools/client-runtime/fork/requestHeaderRules";
import type * as Socket from "effect/socket/Socket";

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

/**
 * Adds the headers of the URL origin to the handshake headers of the caller, such as direct bearer
 * auth. An app built before the native module took headers keeps React Native's socket for them.
 */
export function webSocketWithRequestHeaders(
  construct: Socket.WebSocketConstructor["Service"],
  supportsHeaders: boolean,
): Socket.WebSocketConstructor["Service"] {
  return (url, options) => {
    const { protocols, headers: callHeaders } = normalizeWebSocketOptions(options);
    const headers = mergeWebSocketHeaders(requestHeadersRecord(url), callHeaders);
    if (headers === undefined) return construct(url, protocols);
    if (supportsHeaders) {
      return construct(url, { ...(protocols === undefined ? {} : { protocols }), headers });
    }
    const NativeWebSocket = globalThis.WebSocket as unknown as ReactNativeWebSocketConstructor;
    return new NativeWebSocket(url, protocols ?? null, { headers });
  };
}
