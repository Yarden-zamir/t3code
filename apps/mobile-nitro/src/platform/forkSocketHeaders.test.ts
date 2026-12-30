import { afterEach, expect, it } from "@effect/vitest";
import { setRequestHeaderRules } from "@t3tools/client-runtime/fork/requestHeaderRules";

import { withRequestHeaderRules } from "./forkSocketHeaders.ts";
import { makeConstructor, type NativeSocket, usesNitroNetworking } from "./webSocketConnection.ts";

const subscription = { remove: () => undefined };
const native: NativeSocket = {
  send: async () => undefined,
  close: () => undefined,
  addOnOpenedListener: () => subscription,
  addOnMessageReceivedListener: () => subscription,
  addOnClosedListener: () => subscription,
  addOnErrorListener: () => subscription,
};

afterEach(() => setRequestHeaderRules([]));

it("sends the headers of a machine with every kind of handshake to its exact origin", () => {
  setRequestHeaderRules([
    { origin: "https://mac.example.com", headers: [{ name: "X-Gate", value: "open" }] },
  ]);
  const opened: Array<Readonly<Record<string, string>>> = [];
  const open = withRequestHeaderRules(
    "android",
    makeConstructor((_url, headers = {}) => {
      opened.push(headers);
      return native;
    }),
  );
  open("wss://mac.example.com/ws?ticket=1");
  open("wss://mac.example.com/ws", []);
  open("wss://mac.example.com/ws", { headers: { authorization: "Bearer session" } });
  open("wss://mac.example.com:8443/ws");
  open("wss://mac.example.com.evil.test/ws", { headers: { authorization: "Bearer other" } });
  expect(opened).toEqual([
    { "X-Gate": "open" },
    { "X-Gate": "open" },
    { "X-Gate": "open", authorization: "Bearer session" },
    {},
    { authorization: "Bearer other" },
  ]);
  // Android's Nitro socket sends no headers, so a gated ticket socket must not use it.
  expect(usesNitroNetworking("android", opened[0] ?? {})).toBe(false);
});

it("adds no headers on iOS, where nothing keeps them at their origin yet", () => {
  setRequestHeaderRules([
    { origin: "https://mac.example.com", headers: [{ name: "X-Gate", value: "open" }] },
  ]);
  const opened: Array<unknown> = [];
  withRequestHeaderRules("ios", (_url, options) => {
    opened.push(options);
    return makeConstructor(() => native)("wss://mac.example.com/ws");
  })("wss://mac.example.com/ws");
  expect(opened).toEqual([undefined]);
});
