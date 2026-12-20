import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Socket from "effect/socket/Socket";
import { vi } from "vite-plus/test";

import {
  layerWebSocketConstructor,
  mergeWebSocketHeaders,
  setRequestHeaderRules,
} from "./requestHeaders";

describe("mergeWebSocketHeaders", () => {
  it("merges per-origin headers with caller headers and lets caller headers win case-insensitively", () => {
    expect(mergeWebSocketHeaders(undefined, undefined)).toBeUndefined();
    expect(
      mergeWebSocketHeaders(
        {
          "CF-Access-Client-Id": "id-1",
          "CF-Access-Client-Secret": "secret-1",
          Authorization: "Bearer old",
        },
        { authorization: "Bearer fresh" },
      ),
    ).toEqual({
      "CF-Access-Client-Id": "id-1",
      "CF-Access-Client-Secret": "secret-1",
      authorization: "Bearer fresh",
    });
  });
});

describe("layerWebSocketConstructor", () => {
  it.effect("merges per-origin Cloudflare headers with direct bearer WebSocket headers", () =>
    Effect.gen(function* () {
      const calls: Array<{
        readonly url: string;
        readonly protocols: unknown;
        readonly options: unknown;
      }> = [];
      const FakeWebSocket = vi.fn(function FakeWebSocket(
        url: string,
        protocols?: unknown,
        options?: unknown,
      ) {
        calls.push({ url, protocols, options });
      });
      vi.stubGlobal("WebSocket", FakeWebSocket);
      setRequestHeaderRules([
        {
          origin: "https://mac.example.com",
          headers: [
            { name: "CF-Access-Client-Id", value: "cf-id" },
            { name: "CF-Access-Client-Secret", value: "cf-secret" },
          ],
        },
      ]);
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          setRequestHeaderRules([]);
          vi.unstubAllGlobals();
        }),
      );

      const construct = yield* Socket.WebSocketConstructor;
      construct("wss://mac.example.com/ws", {
        headers: { authorization: "Bearer session-token" },
      });
      construct("wss://other.example.com/ws", {
        headers: { authorization: "Bearer session-token" },
      });
      construct("wss://other.example.com/ws");

      expect(calls).toEqual([
        {
          url: "wss://mac.example.com/ws",
          protocols: null,
          options: {
            headers: {
              "CF-Access-Client-Id": "cf-id",
              "CF-Access-Client-Secret": "cf-secret",
              authorization: "Bearer session-token",
            },
          },
        },
        {
          url: "wss://other.example.com/ws",
          protocols: null,
          options: {
            headers: {
              authorization: "Bearer session-token",
            },
          },
        },
        {
          url: "wss://other.example.com/ws",
          protocols: undefined,
          options: undefined,
        },
      ]);
    }).pipe(Effect.scoped, Effect.provide(layerWebSocketConstructor)),
  );
});
