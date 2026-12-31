import { afterEach, describe, expect, it } from "@effect/vitest";
import { vi } from "vite-plus/test";

import { setRequestHeaderRules, webSocketWithRequestHeaders } from "./requestHeaders";

afterEach(() => {
  setRequestHeaderRules([]);
  vi.unstubAllGlobals();
});

describe("webSocketWithRequestHeaders", () => {
  it.each([true, false])(
    "merges per-origin Cloudflare headers with bearer headers (native headers: %s)",
    (supportsHeaders) => {
      setRequestHeaderRules([
        {
          origin: "https://mac.example.com",
          headers: [
            { name: "CF-Access-Client-Id", value: "cf-id" },
            { name: "CF-Access-Client-Secret", value: "cf-secret" },
          ],
        },
      ]);
      const app: unknown[][] = [];
      const reactNative: unknown[][] = [];
      vi.stubGlobal("WebSocket", function RecordingWebSocket(...args: unknown[]) {
        reactNative.push(args);
      });
      const construct = webSocketWithRequestHeaders((...args) => {
        app.push(args);
        return {} as WebSocket;
      }, supportsHeaders);
      const authorization = "Bearer session-token";
      construct("wss://mac.example.com/ws", { headers: { authorization } });
      construct("wss://other.example.com/ws", { headers: { authorization } });
      construct("wss://other.example.com/ws");

      const cloudflare = { "CF-Access-Client-Id": "cf-id", "CF-Access-Client-Secret": "cf-secret" };
      const withHeaders = [
        ["wss://mac.example.com/ws", { headers: { ...cloudflare, authorization } }],
        ["wss://other.example.com/ws", { headers: { authorization } }],
      ];
      const plain = ["wss://other.example.com/ws", undefined];
      expect(app).toEqual(supportsHeaders ? [...withHeaders, plain] : [plain]);
      expect(reactNative).toEqual(
        supportsHeaders ? [] : withHeaders.map(([url, options]) => [url, null, options]),
      );
    },
  );
});
