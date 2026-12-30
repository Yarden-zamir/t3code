import {
  mergeWebSocketHeaders,
  requestHeadersRecord,
} from "@t3tools/client-runtime/fork/requestHeaderRules";
import type * as Socket from "effect/socket/Socket";

type OpenSocket = Socket.WebSocketConstructor["Service"];

/**
 * Fork: a socket sends the request headers of its exact origin with the handshake. Headers also
 * pick the native socket that can send them, see `usesNitroNetworking`.
 */
export const withRequestHeaderRules =
  (os: "ios" | "android", open: OpenSocket): OpenSocket =>
  (url, options) => {
    const saved = os === "android" ? requestHeadersRecord(url) : undefined;
    if (saved === undefined || typeof options === "string") return open(url, options);
    if (options === undefined || Array.isArray(options)) {
      return open(url, {
        ...(options === undefined ? {} : { protocols: options }),
        headers: saved,
      } as Parameters<OpenSocket>[1]);
    }
    const { headers, ...rest } = options as {
      readonly headers?: Record<string, string>;
      readonly protocols?: string | Array<string>;
    };
    return open(url, {
      ...rest,
      headers: mergeWebSocketHeaders(saved, headers) ?? saved,
    } as Parameters<OpenSocket>[1]);
  };
